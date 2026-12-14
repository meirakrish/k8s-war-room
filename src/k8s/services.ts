// Services and whether any pod is behind them. A Service whose selector matches no pod leaves every pod healthy and the
// application unreachable, so looking at pods alone never finds it.

export interface ServiceSummary {
  name: string;
  /** Labels a pod must all have to receive the Service's traffic. */
  selector: Record<string, string>;
}

export interface PodLabels {
  name: string;
  labels: Record<string, string>;
}

interface RawService {
  metadata: { name: string };
  spec?: { type?: string; selector?: Record<string, string> };
}

interface RawLabeledPod {
  metadata: { name: string; labels?: Record<string, string> };
  status?: { phase?: string };
}

/**
 * The Services that pick pods by label. One with no selector has its endpoints set by hand, and an ExternalName Service
 * is only a DNS alias, so neither is expected to match a pod.
 */
export const summarizeServices = (list: { items: RawService[] }): ServiceSummary[] =>
  list.items.flatMap(({ metadata, spec }) =>
    spec?.type !== "ExternalName" && spec?.selector && Object.keys(spec.selector).length > 0
      ? [{ name: metadata.name, selector: spec.selector }]
      : [],
  );

/** The pods that could serve, with their labels. A finished pod serves nothing. */
export const podLabels = (list: { items: RawLabeledPod[] }): PodLabels[] =>
  list.items
    .filter((pod) => pod.status?.phase !== "Succeeded" && pod.status?.phase !== "Failed")
    .map(({ metadata }) => ({ name: metadata.name, labels: metadata.labels ?? {} }));

export const matches = (selector: Record<string, string>, labels: Record<string, string>): boolean =>
  Object.entries(selector).every(([key, value]) => labels[key] === value);

/**
 * The Services with no pod at all behind them. One whose pods exist and are not ready is left out: those pods are
 * unhealthy, and are investigated as pods.
 */
export const unmatchedServices = (services: readonly ServiceSummary[], pods: readonly PodLabels[]): ServiceSummary[] =>
  services.filter((service) => !pods.some((pod) => matches(service.selector, pod.labels)));
