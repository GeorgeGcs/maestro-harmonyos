import com.fasterxml.jackson.databind.ObjectMapper;
import maestro.cli.harmonyos.HarmonyOsAgentCapabilities;
import maestro.orchestra.yaml.schema.FlowCommandSchema;

class ExportFlowCommandSchema {
    public static void main(String[] args) throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        var schema = mapper.readTree(FlowCommandSchema.INSTANCE.asJson());
        var result = mapper.createObjectNode();
        result.set("schema", schema);
        result.set("harmonyos", mapper.valueToTree(HarmonyOsAgentCapabilities.flowCatalog()));
        System.out.write(mapper.writeValueAsBytes(result));
    }
}
