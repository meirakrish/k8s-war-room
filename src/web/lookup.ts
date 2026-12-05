const MAX_LENGTH = 200;

// A name for something inside the cluster, which a search engine has no use for and which says how the cluster is built.
// A port or a name may be followed by punctuation, but not by more of a name: that keeps `nginx:1.27-alpine`, an image,
// from being taken for a host and a port.
const NOT_MORE_OF_A_NAME = "(?![\\w.-])";
const PORT = "(?::\\d{1,5})?";
const INTERNAL_NAMES = [
  // a cluster DNS name, with a port if it has one: ledger-db.billing.svc.cluster.local:5432, 10-0-0-5.shop.pod.cluster.local
  new RegExp(
    `\\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\\.(?:svc|(?:pod\\.)?cluster\\.local)(?:\\.cluster\\.local)?${PORT}${NOT_MORE_OF_A_NAME}`,
    "gi",
  ),
  // an IPv4 address, with a port if it has one: 10.244.0.5, 10.96.0.1:443
  new RegExp(`\\b(?:\\d{1,3}\\.){3}\\d{1,3}${PORT}${NOT_MORE_OF_A_NAME}`, "g"),
  // a host and a port: ledger-db:5432, redis-master:6379. The host starts with a letter, so a time such as 14:59 is not one.
  new RegExp(`\\b[A-Za-z][A-Za-z0-9._-]*:\\d{1,5}${NOT_MORE_OF_A_NAME}`, "g"),
];

/**
 * Removes what only means something inside the cluster from text that is about to be sent to a search engine: host and
 * port pairs, cluster DNS names and IP addresses. Nothing else is touched, and text with none of them is returned as it
 * was. Where something was removed, the spaces it leaves are tidied up.
 *
 * Known limits: a bare service name with no port, and a two-part name like `ledger-db.billing`, are not recognised,
 * because nothing tells them from an ordinary word or a public host.
 */
export const removeInternalNames = (text: string): string => {
  const cleaned = INTERNAL_NAMES.reduce((out, pattern) => out.replace(pattern, ""), text);
  if (cleaned === text) {
    return text;
  }
  return cleaned
    .replace(/ {2,}/g, " ")
    .replace(/ +([:,])/g, "$1")
    .trim();
};

export const lookupQuery = (taskDescription: string, evidence: string): string | undefined => {
  if (evidence.includes("reason OOMKilled") && evidence.includes("exit code 137")) {
    // OOMKilled
    return undefined;
  }

  if (evidence.includes("exit code 137") || taskDescription.includes("exit code: 137")) {
    // OOMKilled
    return undefined;
  }

  if (evidence.includes('last log line ""') || !evidence.includes('last log line "')) {
    // no last log line
    return undefined;
  }
  if (evidence.includes("reason ImagePullBackOff")) {
    // ImagePullBackOff
    return undefined;
  }

  if (evidence.includes("logs could not be read")) {
    // no logs
    return undefined;
  }

  const dic = taskDescription.split(",").reduce<Record<string, string>>((acc, cur, currentIndex, array) => {
    const [key, value] = cur.split(":");

    if (!key || !value) {
      return acc;
    }
    if (key) {
      acc[key.trim()] = value.trim();
    }

    return acc;
  }, {});

  if (evidence.includes('last log line "')) {
    const idx = evidence.indexOf('last log line "');
    const substr = evidence.substring(idx, evidence.length);
    const cleanQuotes = substr.replace("last log line ", "").replace(/^["']+|["']+$/g, "");
    const line = cleanQuotes
      .replace(dic["Pod"] || "", "")
      .replace(/^\d{4}[/-]\d{2}[/-]\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?\s*/, "") // leading timestamp
      .replace(/^(\[\w+\]\s*)?\d+#\d+:\s*/, (_, severity = "") => severity) // process and thread ids, keep [emerg]
      .trim();
    // before the length limit, so a long name does not use up the room; and nothing left means nothing to search for
    return removeInternalNames(line).substring(0, MAX_LENGTH) || undefined;
  }

  return evidence;
};
