import java.nio.charset.StandardCharsets;
import maestro.orchestra.yaml.schema.FlowCommandSchema;

class ExportFlowCommandSchema {
    public static void main(String[] args) throws Exception {
        System.out.write(FlowCommandSchema.INSTANCE.asJson().getBytes(StandardCharsets.UTF_8));
    }
}
