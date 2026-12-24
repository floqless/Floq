/** GET /v1/plugins/<whatsapp>/api/settings-status. */
export interface WhatsappGrantStatus { alwaysAllowSend: boolean; assistantPhoneSet: boolean; messageMe: boolean }

/** What agents may send on WhatsApp without asking. The switch for the user's own number is on by default and works once a number is saved. */
export function describeWhatsappGrant(status: WhatsappGrantStatus): string {
  if (status.alwaysAllowSend) return "To anyone: without asking";
  return status.assistantPhoneSet && status.messageMe ? "To you: without asking. To others: asks first" : "Asks first";
}
