import java.lang.reflect.InvocationTargetException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.Pattern;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.*;
import maestro.device.Platform;
import maestro.orchestra.*;
import maestro.orchestra.yaml.FlowParseException;
import maestro.orchestra.yaml.YamlCommandReader;
import maestro.utils.FileAccessScope;

/** Uses the installed Maestro parser. No Orchestra, JavaScript engine, bridge or HDC is started. */
class InspectHandoff {
    // Filter before serialization: expanded subflows also retain their config,
    // so serializing a whole command first would repeatedly walk nested hooks.
    @JsonIgnoreProperties({"commands", "config", "script", "scriptString", "originalDescription", "description"})
    private static abstract class DirectFields {}
    static final ObjectMapper JSON = new ObjectMapper().addMixIn(Command.class, DirectFields.class);
    static final Pattern VARIABLE = Pattern.compile("(?<!\\\\)\\$\\{\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*}");
    static final Map<String, Object> dependencies = new LinkedHashMap<>();
    static final Set<String> missing = new TreeSet<>();
    static FileAccessScope scope;
    static int visited;

    // Only a CLI predating offline checks may use the old eager reader. Missing
    // methods, linkage errors and failures inside the checker are fatal.
    static Class<?> checker() {
        try { return Class.forName("maestro.cli.harmonyos.HarmonyOsFlowCheck"); }
        catch (ClassNotFoundException legacy) { return null; }
    }
    static final Class<?> CHECKER = checker();

    private record CheckedFlow(List<MaestroCommand> commands, Map<?, ?> result) {}

    @SuppressWarnings("unchecked")
    private static CheckedFlow inspect(Path file) throws Exception {
        if (CHECKER == null) return new CheckedFlow(YamlCommandReader.INSTANCE.readCommands(file, scope), null);
        try {
            var commands = (List<MaestroCommand>) CHECKER.getMethod("readCommands", Path.class, FileAccessScope.class)
                .invoke(null, file, scope);
            var result = CHECKER.getMethod("inspect", List.class, Path.class, FileAccessScope.class)
                .invoke(null, commands, file, scope);
            return new CheckedFlow(commands, (Map<?, ?>) Objects.requireNonNull(result));
        } catch (InvocationTargetException failure) {
            // A malformed child fails during scoped expansion, before inspect can report it.
            // Use the parser's own source location without opening the tree a second time.
            if (!(failure.getCause() instanceof FlowParseException error)) throw failure;
            String message = error.getTitle() + ". " + error.getErrorMessage().lines().findFirst().orElse("");
            var issue = new LinkedHashMap<String, Object>(Map.of("severity", "error", "code", "FLOW_SYNTAX",
                "file", error.getContentPath().toAbsolutePath().normalize().toString(),
                "message", message.substring(0, Math.min(2048, message.length()))));
            var location = error.getLocation();
            if (location != null && location.getLineNr() > 0) issue.put("line", location.getLineNr());
            if (location != null && location.getColumnNr() > 0) issue.put("column", location.getColumnNr());
            return new CheckedFlow(List.of(), Map.of("protocol", "maestro.harmonyos.flow-check", "schemaVersion", 1,
                "status", "blocked", "diagnostics", List.of(issue), "assets", List.of()));
        }
    }

    static void relativeAsset(String path) {
        if (!path.contains("${") && Path.of(path).getRoot() != null)
            throw new IllegalArgumentException("Handoff asset paths must be relative to use the frozen copy");
    }

    static void source(Path file, String parsed, String kind) throws Exception {
        file = file.toAbsolutePath().normalize();
        String name = file.getFileName().toString().toLowerCase(Locale.ROOT);
        if (!(kind.equals("yaml") ? name.endsWith(".yaml") || name.endsWith(".yml") : name.endsWith(".js")))
            throw new IllegalArgumentException("Handoff dependencies must be YAML or JS files: " + file);
        byte[] bytes = Files.readAllBytes(file);
        if (bytes.length > 4 * 1024 * 1024 || dependencies.size() >= 512)
            throw new IllegalArgumentException("Handoff source budget exceeded");
        if (parsed != null && !Arrays.equals(bytes, parsed.getBytes(StandardCharsets.UTF_8)))
            throw new IllegalArgumentException("Source changed during parsing or is not UTF-8: " + file);
        String sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        dependencies.put(file.toString(), Map.of("path", file.toString(), "sha256", sha, "kind", kind));
    }

    static void variables(JsonNode value, Set<String> defined) {
        if (value.isTextual()) {
            var matches = VARIABLE.matcher(value.asText());
            while (matches.find()) if (!defined.contains(matches.group(1))) missing.add(matches.group(1));
        } else if (value.isContainerNode()) value.forEach(child -> variables(child, defined));
    }

    // Commands evaluate their own guard, count and label in the caller. The body
    // and its hooks get a separate scope and may never run.
    static void directVariables(Command command, Set<String> defined) {
        if (command instanceof ApplyConfigurationCommand || command instanceof CompositeCommand) {
            variables(JSON.valueToTree(command.getLabel()), defined);
            if (command instanceof RunFlowCommand flow) variables(JSON.valueToTree(flow.getCondition()), defined);
            if (command instanceof RepeatCommand repeat) {
                variables(JSON.valueToTree(repeat.getTimes()), defined);
                variables(JSON.valueToTree(repeat.getCondition()), defined);
            }
            if (command instanceof RetryCommand retry) variables(JSON.valueToTree(retry.getMaxRetries()), defined);
        } else variables(JSON.valueToTree(command), defined);
    }

    static boolean requiresBody(CompositeCommand command) throws ReflectiveOperationException {
        if (command instanceof RepeatCommand repeat && repeat.getTimes() != null) {
            if (repeat.getTimes().contains("${") || Integer.parseInt(repeat.getTimes()) == 0) return false;
        }
        var guard = command instanceof RunFlowCommand flow ? flow.getCondition()
            : command instanceof RepeatCommand repeat ? repeat.getCondition() : null;
        if (guard == null) return true;
        if ((guard.getPlatform() != null && guard.getPlatform() != Platform.HARMONYOS) ||
            guard.getVisible() != null || guard.getNotVisible() != null) return false;
        String literal = guard.getScriptCondition();
        if (literal == null) return true;
        if (literal.contains("${")) return false;
        try {
            // This Orchestra function only tests already evaluated strings.
            return (boolean) Class.forName("maestro.orchestra.ConditionValueKt")
                .getMethod("isTruthyConditionValue", String.class).invoke(null, literal);
        } catch (ClassNotFoundException legacy) {
            return "true".equalsIgnoreCase(literal);
        }
    }

    static void collect(List<MaestroCommand> commands, Set<String> inherited, int depth, boolean required) throws Exception {
        if (depth > 64) throw new IllegalArgumentException("Handoff command nesting budget exceeded");
        var defined = new HashSet<>(inherited);
        // Orchestra evaluates this level's DefineVariables commands before configuration and actions.
        for (var wrapped : commands) {
            if (wrapped.asCommand() instanceof DefineVariablesCommand definition) {
                if (required) variables(JSON.valueToTree(definition.getEnv()), defined);
                defined.addAll(definition.getEnv().keySet());
            }
        }
        for (var wrapped : commands) {
            if (++visited > 100000) throw new IllegalArgumentException("Handoff command count budget exceeded");
            var info = wrapped.getSourceInfo();
            if (info != null && info.getPath() != null) source(Path.of(info.getPath()), info.getSource(), "yaml");
            var command = wrapped.asCommand();
            if (command == null) continue;
            if (command instanceof DefineVariablesCommand) continue;
            // Check direct ${NAME} references only. Complex expressions and scripts remain runtime work.
            boolean checkFields = required && !command.getOptional();
            if (checkFields) directVariables(command, defined);
            String child = command instanceof RunFlowCommand flow ? flow.getSourceDescription()
                : command instanceof RetryCommand retry ? retry.getSourceDescription() : null;
            if (child != null) {
                if (child.contains("${") || Path.of(child).isAbsolute()) throw new IllegalArgumentException("Handoff Flow paths must be static and relative");
                if (info == null || info.getPath() == null) throw new IllegalArgumentException("Child Flow has no source anchor");
                var childConfig = command instanceof RunFlowCommand flow ? flow.getConfig() : ((RetryCommand) command).getConfig();
                if (CHECKER == null || childConfig != null)
                    source(scope.resolve(Path.of(info.getPath()).toAbsolutePath().getParent(), child), null, "yaml");
            }
            if (command instanceof RunScriptCommand script) {
                if (script.getSourceDescription().contains("${") || Path.of(script.getSourceDescription()).isAbsolute() ||
                    (CHECKER == null && script.getScriptDir() == null))
                    throw new IllegalArgumentException("Handoff script paths must be static and relative");
                if (script.getScriptDir() != null)
                    source(Path.of(script.getScriptDir()).resolve(Path.of(script.getSourceDescription()).getFileName()), script.getScript(), "script");
            }
            if (command instanceof AssertScreenshotCommand screenshot) relativeAsset(screenshot.getPath());
            // The legacy reader has already converted every media reference to an absolute path.
            if (CHECKER != null && command instanceof AddMediaCommand media) media.getMediaPaths().forEach(InspectHandoff::relativeAsset);
            MaestroConfig config = command instanceof ApplyConfigurationCommand applied ? applied.getConfig() : null;
            boolean checkBody = checkFields;
            if (command instanceof CompositeCommand composite) {
                // Always collect and confine sources, even in conditional branches.
                checkBody = checkFields && requiresBody(composite);
                collect(composite.subCommands(), defined, depth + 1, checkBody);
                config = composite.config();
            }
            if (command instanceof RetryCommand retry) config = retry.getConfig();
            if (config != null) {
                // Hooks run after child env setup; RunFlow config fields are evaluated in its caller.
                var configDefined = new HashSet<>(defined);
                if (command instanceof CompositeCommand composite) {
                    for (var item : composite.subCommands()) {
                        if (item.asCommand() instanceof DefineVariablesCommand definition) configDefined.addAll(definition.getEnv().keySet());
                    }
                }
                if (checkFields) {
                    var fieldScope = command instanceof RunFlowCommand ? defined : configDefined;
                    variables(JSON.valueToTree(config.getAppId()), fieldScope);
                    variables(JSON.valueToTree(config.getName()), fieldScope);
                    variables(JSON.valueToTree(config.getProperties()), fieldScope);
                }
                // An expanded ApplyConfigurationCommand already visited these hooks.
                if (command instanceof CompositeCommand composite &&
                    YamlCommandReader.INSTANCE.getConfig(composite.subCommands()) == config) continue;
                if (config.getOnFlowStart() != null) collect(config.getOnFlowStart().getCommands(), configDefined, depth + 1, checkBody);
                if (config.getOnFlowComplete() != null) collect(config.getOnFlowComplete().getCommands(), configDefined, depth + 1, checkBody);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 0 && System.getenv("HANDOFF_INSPECTION") != null) {
            var directory = Path.of(System.getenv("HANDOFF_INSPECTION"));
            args = new String[]{directory.resolve("request.json").toString(), directory.resolve("response.json").toString()};
        }
        if (args.length != 2) throw new IllegalArgumentException("REQUEST NEW_RESPONSE");
        var request = JSON.readTree(Path.of(args[0]).toFile());
        Path root = Path.of(request.get("sourceRoot").asText()).toAbsolutePath().normalize();
        Path file = Path.of(request.get("flow").asText()).toAbsolutePath().normalize();
        scope = FileAccessScope.Companion.under(root);
        if (!maestro.orchestra.workspace.FiltersKt.isFlowFile(file, null)) throw new IllegalArgumentException("Select one top-level Maestro YAML file");
        var inspection = inspect(file);
        var commands = inspection.commands();
        var check = inspection.result();
        var defined = new HashSet<>(Set.of("output", "maestro", "http", "MAESTRO_FILENAME", "MAESTRO_DEVICE_UDID", "MAESTRO_SHARD_ID", "MAESTRO_SHARD_INDEX"));
        defined.addAll(Set.of("true", "false", "null", "undefined", "NaN", "Infinity", "this"));
        request.get("environmentNames").forEach(node -> defined.add(node.asText()));
        source(file, null, "yaml");
        // Keep the complete native diagnostic on disk even when a required file is missing.
        if (check == null || "passed".equals(check.get("status")) || "deferred".equals(check.get("status")))
            collect(commands, defined, 0, true);
        if (!missing.isEmpty()) throw new IllegalArgumentException("Missing handoff parameters (use --env NAME=value): " + missing);
        var config = YamlCommandReader.INSTANCE.getConfig(commands);
        String name = config != null && config.getName() != null ? config.getName() : file.getFileName().toString();
        var output = new LinkedHashMap<String, Object>(Map.of("protocol", "maestro.harmonyos.handoff-inspection", "schemaVersion", 1,
            "flow", file.toString(), "name", name, "dependencies", new ArrayList<>(dependencies.values()),
            "scriptsExecuted", false, "variableCheck", "direct_named_references"));
        output.put("flowCheck", check);
        Files.writeString(Path.of(args[1]), JSON.writeValueAsString(output), StandardOpenOption.CREATE_NEW);
    }
}
