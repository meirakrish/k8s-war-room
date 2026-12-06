/** A short id that is unique in practice: the time, then a random part. Tasks are named with it. */
export const quickId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
