import { randomBytes, randomUUID } from "node:crypto";
import type { Duplex } from "node:stream";
import { connect as tlsConnect } from "node:tls";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { requestSignal, requestWait } from "@aster/runtime";

/**
 * Google Workspace SMTP over implicit TLS (port 465 only, so no STARTTLS downgrade).
 * Dependency-free because npm run audit:deps pins the lockfile hash. No delivery has
 * been exercised against a real server. Bodies, recipients and credentials are never
 * logged, and server reply text is never kept because it can echo addresses.
 */

/** SecureString JSON: {"host","port":465,"user","password"}. Create it outside code. */
export const SMTP_PARAMETER_NAME = "/aster/stage1/nonclinical/rest/smtp";
/** Owner decision 2026-11-01. Envelope and From address, not a secret. */
export const MAIL_FROM_ADDRESS = "insights@aretehealth.tech";
const DEFAULT_COMMAND_TIMEOUT_MS = 10000;
const MAX_MESSAGE_BYTES = 20 * 1024 * 1024;

export type MailAttachment = {
  filename: string;
  contentType: string;
  content: string | Buffer;
};
export type Mail = {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
  /** Display name, for example "[User Name] via Command Center" (PRD attribution). */
  fromName?: string;
  /** Where a reply goes: the person the mail is sent for. The From stays the platform address. */
  replyTo?: string;
  attachments?: MailAttachment[];
};
// Dropped rather than sent if it is not one plain address, so it can never add a header.
const PLAIN_ADDRESS = /^[^\s<>,;:"\\@]+@[^\s<>,;:"\\@]+$/;
export type SmtpCredentials = {
  host: string;
  port: number;
  user: string;
  password: string;
  /**
   * The address mail goes out from: the client's own mailbox, which their mail service lets
   * this login send as. Absent: MAIL_FROM_ADDRESS. Not a secret; kept beside the login it needs.
   */
  from?: string;
};

/** The message definitely was not accepted. Maps to 503 email_transport_unavailable. */
export class MailUnavailableError extends Error {
  constructor(readonly reason: string = "transport_unavailable") {
    super("approved email transport unavailable");
    this.name = "MailUnavailableError";
  }
}
/** The whole message was written but no verdict arrived. Must never be resent automatically. */
export class MailDeliveryUncertainError extends Error {
  constructor() {
    super("email delivery outcome unknown");
    this.name = "MailDeliveryUncertainError";
  }
}

function checkedCredentials(value: unknown): SmtpCredentials {
  const record = value as Record<string, unknown> | null;
  if (
    !record ||
    typeof record.host !== "string" ||
    !/^[A-Za-z0-9.-]{1,253}$/.test(record.host) ||
    Number(record.port) !== 465 ||
    typeof record.user !== "string" ||
    !record.user ||
    typeof record.password !== "string" ||
    !record.password ||
    (record.from !== undefined &&
      (typeof record.from !== "string" ||
        record.from.length > 254 ||
        !PLAIN_ADDRESS.test(record.from)))
  )
    throw new Error("SMTP credentials unavailable");
  return {
    host: record.host,
    port: 465,
    user: record.user,
    password: record.password,
    ...(typeof record.from === "string" ? { from: record.from } : {}),
  };
}

type ParameterClient =
  | Pick<SSMClient, "send">
  | { send: (...args: never[]) => unknown };
export async function loadSmtpCredentials(
  abortSignal?: AbortSignal,
  client: ParameterClient = new SSMClient({ region: "ap-south-1" }),
): Promise<SmtpCredentials> {
  const result = (await requestWait(async () =>
    (client as SSMClient).send(
      new GetParameterCommand({
        Name: SMTP_PARAMETER_NAME,
        WithDecryption: true,
      }),
      { abortSignal: requestSignal(abortSignal) },
    ),
  )) as { Parameter?: { Value?: string } };
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.Parameter?.Value ?? "null");
  } catch {
    // The syntax error would quote the secret value.
    throw new Error("SMTP credentials unavailable");
  }
  return checkedCredentials(parsed);
}

const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/;
const addresses = (list: string[] = []) => {
  for (const address of list)
    if (address.length > 254 || !ADDRESS.test(address))
      throw new MailUnavailableError("invalid_message");
  return list;
};
const headerText = (value: string) => {
  // eslint-disable-next-line no-control-regex -- header injection defense
  if (/[\x00-\x1f\x7f]/.test(value))
    throw new MailUnavailableError("invalid_message");
  return value;
};
const isAscii = (value: string) => /^[\x20-\x7e]*$/.test(value);

/** RFC 2047 words of at most 75 octets, split on code points so UTF-8 is never cut. */
function encodedWords(value: string): string[] {
  const words: string[] = [];
  let current = "";
  const flush = () => {
    if (current)
      words.push(
        `=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`,
      );
    current = "";
  };
  for (const char of value) {
    if (Buffer.byteLength(current + char, "utf8") > 45) flush();
    current += char;
  }
  flush();
  return words;
}
const unstructured = (value: string) =>
  isAscii(value) ? value : encodedWords(value).join("\r\n ");
const domainOf = (address: string) => address.split("@")[1]!;
const sender = (name: string | undefined, from: string) => {
  if (!name) return from;
  const display = isAscii(name)
    ? `"${name.replace(/[\\"]/g, "\\$&")}"`
    : encodedWords(name).join("\r\n ");
  return `${display} <${from}>`;
};
const wrapBase64 = (data: Buffer) => {
  const encoded = data.toString("base64");
  const lines: string[] = [];
  for (let at = 0; at < encoded.length; at += 76)
    lines.push(encoded.slice(at, at + 76));
  return lines.join("\r\n");
};
const safeFilename = (name: string) =>
  name.replace(/[^A-Za-z0-9 ._-]/g, "").slice(0, 120) || "attachment";
const safeContentType = (type: string) =>
  /^[a-z0-9.+-]+\/[a-z0-9.+-]+(; ?charset=[a-z0-9-]+)?$/i.test(type)
    ? type
    : "application/octet-stream";

/** Bcc goes in the envelope only. Every body part is base64, so no line can start a command. */
export function buildMessage(
  mail: Mail,
  now = new Date(),
  from: string = MAIL_FROM_ADDRESS,
): Buffer {
  const headers = [
    `From: ${sender(mail.fromName === undefined ? undefined : headerText(mail.fromName), from)}`,
    ...(mail.to.length ? [`To: ${mail.to.join(",\r\n ")}`] : []),
    ...(mail.cc?.length ? [`Cc: ${mail.cc.join(",\r\n ")}`] : []),
    ...(mail.replyTo && PLAIN_ADDRESS.test(mail.replyTo)
      ? [`Reply-To: ${mail.replyTo}`]
      : []),
    `Subject: ${unstructured(headerText(mail.subject))}`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domainOf(from)}>`,
    "MIME-Version: 1.0",
  ];
  const htmlPart = [
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(Buffer.from(mail.html, "utf8")),
  ].join("\r\n");
  if (!mail.attachments?.length)
    return Buffer.from([...headers, htmlPart].join("\r\n"), "latin1");
  const boundary = `octa-${randomBytes(18).toString("hex")}`;
  const parts = [
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    htmlPart,
  ];
  for (const attachment of mail.attachments) {
    const filename = safeFilename(attachment.filename);
    parts.push(
      `--${boundary}`,
      `Content-Type: ${safeContentType(attachment.contentType)}; name="${filename}"`,
      `Content-Disposition: attachment; filename="${filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      wrapBase64(
        typeof attachment.content === "string"
          ? Buffer.from(attachment.content, "utf8")
          : attachment.content,
      ),
    );
  }
  parts.push(`--${boundary}--`);
  return Buffer.from([...headers, ...parts].join("\r\n"), "latin1");
}

/** Reads complete SMTP replies, including multi-line continuations, within a time limit. */
class Replies {
  private text = "";
  private waiter?: {
    resolve: (code: number) => void;
    reject: (error: Error) => void;
  };
  private ended?: Error;
  constructor(
    socket: Duplex,
    private timeoutMs: number,
  ) {
    socket.on("data", (chunk: Buffer) => {
      this.text += chunk.toString("latin1");
      this.settle();
    });
    const end = () => {
      this.ended ??= new Error("connection ended");
      this.settle();
    };
    socket.once("close", end);
    socket.once("end", end);
    socket.on("error", end);
  }
  private take(): number | undefined {
    for (const match of this.text.matchAll(/^(\d{3})([ -]).*\r?\n/gm))
      if (match[2] === " ") {
        this.text = this.text.slice(match.index + match[0].length);
        return Number(match[1]);
      }
    return undefined;
  }
  private settle() {
    if (!this.waiter) return;
    const code = this.take();
    if (code !== undefined) this.waiter.resolve(code);
    else if (this.ended) this.waiter.reject(this.ended);
  }
  next(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("reply timeout")),
        this.timeoutMs,
      );
      const clear =
        <T>(fn: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          this.waiter = undefined;
          fn(value);
        };
      this.waiter = { resolve: clear(resolve), reject: clear(reject) };
      this.settle();
    });
  }
}

export type SmtpConnector = (
  credentials: SmtpCredentials,
  signal?: AbortSignal,
) => Promise<Duplex>;
const tlsConnector: SmtpConnector = (credentials, signal) =>
  new Promise((resolve, reject) => {
    const socket = tlsConnect({
      host: credentials.host,
      port: credentials.port,
      servername: credentials.host,
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      ...(signal ? { signal } : {}),
    });
    socket.setTimeout(DEFAULT_COMMAND_TIMEOUT_MS, () =>
      socket.destroy(new Error("socket timeout")),
    );
    socket.once("secureConnect", () => resolve(socket));
    socket.once("error", reject);
  });

const warn = (reason: string) =>
  console.warn(JSON.stringify({ event: "octa_mail_failure", reason }));

/** Lazy transport; only completed credential values can be reused by another send. */
export function createSmtpTransport(overrides?: {
  loadCredentials?: () => Promise<SmtpCredentials>;
  connect?: SmtpConnector;
  commandTimeoutMs?: number;
}) {
  let cached: SmtpCredentials | undefined;
  const load = overrides?.loadCredentials ?? (() => loadSmtpCredentials());
  const connect = overrides?.connect ?? tlsConnector;
  const timeoutMs = overrides?.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;

  return async (mail: Mail): Promise<void> => {
    const refuse = (reason: string) => {
      warn(reason);
      return new MailUnavailableError(reason);
    };
    let envelope: string[];
    let message: Buffer;
    try {
      envelope = [
        ...new Set([
          ...addresses(mail.to),
          ...addresses(mail.cc),
          ...addresses(mail.bcc),
        ]),
      ];
      if (!envelope.length) throw new MailUnavailableError("invalid_message");
      // Built here to refuse a bad message before any login is read; rebuilt below
      // only when the mail settings name the client's own From address.
      message = buildMessage(mail);
      if (message.length > MAX_MESSAGE_BYTES)
        throw new MailUnavailableError("message_too_large");
    } catch (error) {
      throw refuse(
        error instanceof MailUnavailableError
          ? error.reason
          : "invalid_message",
      );
    }
    let credentials: SmtpCredentials;
    try {
      credentials = cached ?? (await load());
      cached = credentials;
    } catch {
      throw refuse("credentials_unavailable");
    }
    const from = credentials.from ?? MAIL_FROM_ADDRESS;
    if (from !== MAIL_FROM_ADDRESS)
      message = buildMessage(mail, new Date(), from);
    let socket: Duplex;
    try {
      socket = await connect(credentials, requestSignal());
    } catch {
      throw refuse("connect_failed");
    }
    let committed = false;
    try {
      socket.on("error", () => undefined);
      const replies = new Replies(socket, timeoutMs);
      const command = async (line: string, ok: number[], reason: string) => {
        socket.write(`${line}\r\n`);
        if (!ok.includes(await replies.next()))
          throw new MailUnavailableError(reason);
      };
      if ((await replies.next()) !== 220)
        throw new MailUnavailableError("greeting_rejected");
      await command(`EHLO ${domainOf(from)}`, [250], "ehlo_rejected");
      try {
        await command(
          `AUTH PLAIN ${Buffer.from(`\0${credentials.user}\0${credentials.password}`).toString("base64")}`,
          [235],
          "auth_rejected",
        );
      } catch (error) {
        // Force a fresh parameter read next time, for example after rotation.
        cached = undefined;
        throw error;
      }
      await command(`MAIL FROM:<${from}>`, [250], "sender_rejected");
      for (const address of envelope)
        await command(`RCPT TO:<${address}>`, [250, 251], "recipient_rejected");
      await command("DATA", [354], "data_rejected");
      socket.write(message);
      socket.write("\r\n.\r\n");
      committed = true;
      if ((await replies.next()) !== 250)
        throw new MailUnavailableError("message_rejected");
      committed = false;
      socket.write("QUIT\r\n");
    } catch (error) {
      if (error instanceof MailUnavailableError) throw refuse(error.reason);
      if (committed) {
        warn("delivery_uncertain");
        throw new MailDeliveryUncertainError();
      }
      throw refuse("session_failed");
    } finally {
      socket.destroy();
    }
  };
}

const lambdaTransport = createSmtpTransport();
/**
 * The wired store default. Outside Lambda it refuses without touching SSM or the network,
 * so local runs and tests cannot send. Injecting deps.sendMail replaces it entirely.
 */
export const defaultSendMail = async (mail: Mail): Promise<void> => {
  if (!process.env.AWS_LAMBDA_FUNCTION_NAME)
    throw new MailUnavailableError("transport_not_configured");
  return lambdaTransport(mail);
};
