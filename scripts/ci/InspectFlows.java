import java.lang.reflect.InvocationTargetException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import maestro.orchestra.*;
import maestro.orchestra.yaml.FlowParseException;
import maestro.orchestra.yaml.YamlCommandReader;
import maestro.utils.FileAccessScope;

/** Parses with the installed Maestro reader. Never creates an Orchestra or evaluates JavaScript. */
class InspectFlows {
    private static final Map<String, Object> dependencies = new LinkedHashMap<>();
    private static final Set<String> assetPaths = new LinkedHashSet<>();
    private static int visited;
    private static FileAccessScope scope;

    private static Class<?> checker() {
        try { return Class.forName("maestro.cli.harmonyos.HarmonyOsFlowCheck"); }
        catch (ClassNotFoundException legacy) { return null; }
    }
    private static final Class<?> CHECKER = checker();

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

    // The CLI reports readable files only. Keep every static candidate as well,
    // because adding an on-disk baseline can shadow an earlier takeScreenshot.
    private static void asset(Path directory, String name, boolean screenshot) throws Exception {
        if (name.contains("${")) throw new IllegalArgumentException("Dynamic asset paths cannot be frozen for CI. Use a fixed path.");
        if (screenshot) name = (String) Class.forName("maestro.orchestra.ScreenshotReferenceKt")
            .getMethod("normalizeScreenshotPath", String.class).invoke(null, name);
        assetPaths.add(scope.resolve(directory, name).toString());
    }

    private static void source(Path file, String parsed, String kind) throws Exception {
        file = file.toAbsolutePath().normalize();
        var name = file.getFileName().toString().toLowerCase(Locale.ROOT);
        if (!(kind.equals("yaml") ? name.endsWith(".yaml") || name.endsWith(".yml") : name.endsWith(".js")))
            throw new IllegalArgumentException("CI static dependencies must use YAML or JS extensions: " + file);
        var bytes = Files.readAllBytes(file);
        if (bytes.length > 4 * 1024 * 1024) throw new IllegalArgumentException("Static source exceeds 4 MiB: " + file);
        if (parsed != null && !Arrays.equals(bytes, parsed.getBytes(StandardCharsets.UTF_8)))
            throw new IllegalArgumentException("Source changed during parsing or is not consistent UTF-8: " + file);
        var digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        dependencies.put(file.toString(), Map.of("path", file.toString(), "sha256", digest, "kind", kind));
    }

    private static void collect(List<MaestroCommand> commands, int depth) throws Exception {
        if (depth > 64) throw new IllegalArgumentException("Static command tree is too deep");
        for (var command : commands) {
            if (++visited > 100000) throw new IllegalArgumentException("Too many static commands");
            var info = command.getSourceInfo();
            if (info != null && info.getPath() != null) source(Path.of(info.getPath()), info.getSource(), "yaml");
            var actual = command.asCommand();
            String childFile = actual instanceof RunFlowCommand flow ? flow.getSourceDescription()
                : actual instanceof RetryCommand retry ? retry.getSourceDescription() : null;
            if (childFile != null) {
                if (childFile.contains("${")) throw new IllegalArgumentException("Dynamic Flow file paths are not frozen");
                if (info == null || info.getPath() == null) throw new IllegalArgumentException("Referenced Flow has no source anchor");
                // Empty child Flows have no SourceInfo-bearing child commands.
                var childConfig = actual instanceof RunFlowCommand flow ? flow.getConfig() : ((RetryCommand) actual).getConfig();
                if (CHECKER == null || childConfig != null)
                    source(scope.resolve(Path.of(info.getPath()).toAbsolutePath().getParent(), childFile), null, "yaml");
            }
            if (actual instanceof RunScriptCommand script) {
                if (script.getSourceDescription().contains("${")) throw new IllegalArgumentException("Dynamic script file paths are not frozen");
                if (script.getScriptDir() == null && CHECKER == null) throw new IllegalArgumentException("Script file identity is unavailable");
                if (script.getScriptDir() != null)
                    source(Path.of(script.getScriptDir()).resolve(Path.of(script.getSourceDescription()).getFileName()), script.getScript(), "script");
            }
            if (CHECKER != null && (actual instanceof AddMediaCommand || actual instanceof AssertScreenshotCommand)) {
                if (info == null || info.getPath() == null) throw new IllegalArgumentException("Asset has no source anchor");
                var directory = Path.of(info.getPath()).toAbsolutePath().getParent();
                if (actual instanceof AddMediaCommand media) {
                    for (var name : media.getMediaPaths()) asset(directory, name, false);
                } else {
                    var screenshot = (AssertScreenshotCommand) actual;
                    asset(screenshot.getFlowPath() == null ? directory : screenshot.getFlowPath(), screenshot.getPath(), true);
                }
            }
            MaestroConfig config = null;
            if (actual instanceof ApplyConfigurationCommand applied) config = applied.getConfig();
            if (actual instanceof CompositeCommand composite) {
                collect(composite.subCommands(), depth + 1);
                config = composite.config();
            }
            if (actual instanceof RetryCommand retry) config = retry.getConfig();
            if (config != null) {
                if (actual instanceof CompositeCommand composite &&
                    YamlCommandReader.INSTANCE.getConfig(composite.subCommands()) == config) continue;
                if (config.getOnFlowStart() != null) collect(config.getOnFlowStart().getCommands(), depth + 1);
                if (config.getOnFlowComplete() != null) collect(config.getOnFlowComplete().getCommands(), depth + 1);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 2) throw new IllegalArgumentException("Expected request and new output paths");
        var mapper = new ObjectMapper();
        var request = mapper.readTree(Files.readString(Path.of(args[0])));
        var root = Path.of(request.path("sourceRoot").asText()).toAbsolutePath().normalize();
        scope = FileAccessScope.Companion.under(root);
        var flows = new ArrayList<Object>();
        var checks = new ArrayList<Object>();
        for (var flow : request.path("flows")) {
            var file = Path.of(flow.path("path").asText()).toAbsolutePath().normalize();
            if (!maestro.orchestra.workspace.FiltersKt.isFlowFile(file, null))
                throw new IllegalArgumentException("Declared top-level file is not selected as a native CLI Flow: " + file);
            var inspection = inspect(file);
            var commands = inspection.commands();
            var check = inspection.result();
            assetPaths.clear();
            var config = YamlCommandReader.INSTANCE.getConfig(commands);
            var fileName = file.getFileName().toString();
            var name = config != null && config.getName() != null ? config.getName() : fileName.substring(0, fileName.lastIndexOf('.'));
            // A syntax failure has no parsed header. Keep the declared identity for
            // the blocked result only, so a name mismatch cannot mask its location.
            if (commands.isEmpty() && check != null && "blocked".equals(check.get("status"))) name = flow.path("name").asText();
            else if (!name.equals(flow.path("name").asText())) throw new IllegalArgumentException("Declared Flow name differs from Maestro configuration: " + file);
            source(file, null, "yaml");
            if (check == null || "passed".equals(check.get("status")) || "deferred".equals(check.get("status")))
                collect(commands, 0);
            if (check != null) checks.add(Map.of("path", file.toString(), "result", check, "assetPaths", List.copyOf(assetPaths)));
            flows.add(Map.of("path", file.toString(), "name", name));
        }
        var output = new LinkedHashMap<String, Object>(Map.of("protocol", "maestro.harmonyos.ci-static-flows",
            "schemaVersion", 1, "flows", flows, "dependencies", new ArrayList<>(dependencies.values())));
        output.put("flowChecks", CHECKER == null ? null : checks);
        Files.writeString(Path.of(args[1]), mapper.writeValueAsString(output), StandardOpenOption.CREATE_NEW);
        System.out.println("CI_STATIC_FLOWS_PARSED; no commands or JavaScript executed");
    }
}
