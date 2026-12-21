/**
 * An error whose message is someone else's answer, written for people: a registry's, S3's, a sign-in provider's, a
 * directory's, an import or template source's, a notification endpoint's, or the address guard's word on an address.
 * The API passes it on as it is (faults.ts), with `answer_status` (502: another service failed, unless the class says
 * otherwise). It is never a fault in Core. No imports: the error classes of any module extend it.
 */
export class PassedOn extends Error {
  answer_status = 502;
}
