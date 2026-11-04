// Injectable transport contract; no credential access or custom SMTP.
export type MailAttachment = {
  filename: string;
  contentType: string;
  content: string;
};
export type Mail = {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
  attachments?: MailAttachment[];
};

export class MailUnavailableError extends Error {
  constructor() {
    super("approved email transport unavailable");
    this.name = "MailUnavailableError";
  }
}
