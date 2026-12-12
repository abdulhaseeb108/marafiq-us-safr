/**
 * A document that cannot be read however often it is tried: the problem is in the file,
 * not in the server. The queue fails such a job at once instead of retrying it, and
 * records `code` and `staffMessage`. The message is a fixed phrase: it never carries
 * anything from inside the file.
 */
export abstract class PermanentDocumentError extends Error {
  abstract readonly code: string;
  abstract readonly staffMessage: string;
}
