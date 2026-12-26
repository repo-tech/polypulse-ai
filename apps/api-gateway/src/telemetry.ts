import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { Resource } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { trace } from "@opentelemetry/api";

const otlpEndpoint =
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/$/, "") ??
  "http://127.0.0.1:4318";

export const telemetry = new NodeSDK({
  resource: new Resource({
    [ATTR_SERVICE_NAME]: "polypulse-api-gateway",
  }),
  traceExporter: new OTLPTraceExporter({
    url: `${otlpEndpoint}/v1/traces`,
  }),
});

export const tracer = trace.getTracer("polypulse-api-gateway", "0.1.0");

export async function startTelemetry(): Promise<void> {
  await telemetry.start();
}

export async function shutdownTelemetry(): Promise<void> {
  await telemetry.shutdown();
}
