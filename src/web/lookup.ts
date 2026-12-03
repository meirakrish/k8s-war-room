const MAX_LENGTH = 200;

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
  console.log("dic", dic);

  if (evidence.includes('last log line "')) {
    const idx = evidence.indexOf('last log line "');
    const substr = evidence.substring(idx, evidence.length);
    const cleanQuotes = substr.replace("last log line ", "").replace(/^["']+|["']+$/g, "");
    return cleanQuotes
      .replace(dic["Pod"] || "", "")
      .replace(/^\d{4}[/-]\d{2}[/-]\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?\s*/, "") // leading timestamp
      .replace(/^(\[\w+\]\s*)?\d+#\d+:\s*/, (_, severity = "") => severity) // process and thread ids, keep [emerg]
      .trim()
      .substring(0, MAX_LENGTH);
  }

  return evidence;
};
