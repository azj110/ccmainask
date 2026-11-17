import { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSmtpTransport,
  defaultSendMail,
  loadSmtpCredentials,
  MAIL_FROM_ADDRESS,
  MailDeliveryUncertainError,
  MailUnavailableError,
  SMTP_PARAMETER_NAME,
  type Mail,
  type SmtpCredentials,
} from "../src/octa/platform/smtp.js";

const creds: SmtpCredentials = {
  host: "smtp.synthetic.test",
  port: 465,
  user: "sender@synthetic.test",
  password: "synthetic-password",
};
const mail: Mail = {
  to: ["to@synthetic.test"],
  cc: ["cc@synthetic.test"],
  bcc: ["hidden@synthetic.test"],
  subject: "Synthetic subject",
  html: "<p>Synthetic body</p>",
};
type Behaviour = {
  reject?: Record<string, string>;
  /** After the end of DATA: reply, drop the connection, or stay silent. */
  afterData?: "ok" | "reject" | "drop" | "silent";
  dropAt?: string;
};

/** In-memory SMTP peer. No socket is ever opened in these tests. */
class FakeServer extends Duplex {
  commands: string[] = [];
  data = "";
  private inData = false;
  private buffer = "";
  constructor(private behaviour: Behaviour = {}) {
    super();
    queueMicrotask(() => this.push("220 synthetic ready\r\n"));
  }
  override _read() {}
  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void,
  ) {
    this.buffer += chunk.toString("latin1");
    this.pump();
    done();
  }
  private reply(text: string) {
    queueMicrotask(() => this.push(`${text}\r\n`));
  }
  private pump() {
    if (this.inData) {
      const end = this.buffer.indexOf("\r\n.\r\n");
      if (end < 0) return;
      this.data = this.buffer.slice(0, end + 2);
      this.buffer = this.buffer.slice(end + 5);
      this.inData = false;
      const after = this.behaviour.afterData ?? "ok";
      if (after === "ok") this.reply("250 2.0.0 accepted");
      if (after === "reject") this.reply("554 5.7.0 rejected recipient text");
      if (after === "drop") this.destroy();
    }
    for (
      let at = this.buffer.indexOf("\r\n");
      at >= 0 && !this.inData;
      at = this.buffer.indexOf("\r\n")
    ) {
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 2);
      this.commands.push(line);
      const verb = line.split(/[ :]/)[0]!;
      if (this.behaviour.dropAt === verb) return void this.destroy();
      const rejected = this.behaviour.reject?.[verb];
      if (rejected) this.reply(rejected);
      else if (verb === "EHLO")
        this.reply("250-synthetic\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME");
      else if (verb === "AUTH") this.reply("235 2.7.0 ok");
      else if (verb === "MAIL" || verb === "RCPT") this.reply("250 ok");
      else if (verb === "DATA") {
        this.inData = true;
        this.reply("354 go");
        this.pump();
      } else if (verb === "QUIT") this.reply("221 bye");
    }
  }
}

function transport(behaviour: Behaviour = {}, timeout = 200) {
  const servers: FakeServer[] = [];
  const connect = vi.fn(async () => {
    const server = new FakeServer(behaviour);
    servers.push(server);
    return server;
  });
  const loadCredentials = vi.fn(async () => creds);
  return {
    send: createSmtpTransport({
      connect,
      loadCredentials,
      commandTimeoutMs: timeout,
    }),
    connect,
    loadCredentials,
    servers,
  };
}
/** Headers and part bodies from the message the fake server received. */
const headersOf = (data: string) => data.slice(0, data.indexOf("\r\n\r\n"));

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.AWS_LAMBDA_FUNCTION_NAME;
});

describe("SMTP transport", () => {
  it("documents a parameter name and the owner-approved sender as constants", () => {
    expect(SMTP_PARAMETER_NAME).toBe("/aster/stage1/nonclinical/rest/smtp");
    expect(MAIL_FROM_ADDRESS).toBe("insights@aretehealth.tech");
  });

  it("runs the SMTP conversation, authenticates, and hides Bcc from headers", async () => {
    const t = transport();
    await t.send({ ...mail, fromName: "Asha Rao via Command Center" });
    const server = t.servers[0]!;
    expect(server.commands.map((c) => c.split(" ")[0])).toEqual([
      "EHLO",
      "AUTH",
      "MAIL",
      "RCPT",
      "RCPT",
      "RCPT",
      "DATA",
      "QUIT",
    ]);
    expect(server.commands[1]).toBe(
      `AUTH PLAIN ${Buffer.from(`\0${creds.user}\0${creds.password}`).toString("base64")}`,
    );
    expect(server.commands[2]).toBe(`MAIL FROM:<${MAIL_FROM_ADDRESS}>`);
    expect(server.commands.slice(3, 6)).toEqual([
      "RCPT TO:<to@synthetic.test>",
      "RCPT TO:<cc@synthetic.test>",
      "RCPT TO:<hidden@synthetic.test>",
    ]);
    const headers = headersOf(server.data);
    expect(headers).toContain(
      `From: "Asha Rao via Command Center" <${MAIL_FROM_ADDRESS}>`,
    );
    expect(headers).toContain("To: to@synthetic.test");
    expect(headers).toContain("Cc: cc@synthetic.test");
    expect(headers).toContain("Subject: Synthetic subject");
    expect(headers).toMatch(/Message-ID: <[0-9a-f-]+@aretehealth\.tech>/);
    expect(server.data).not.toContain("hidden@synthetic.test");
    expect(server.data).toContain(
      Buffer.from(mail.html).toString("base64").slice(0, 20),
    );
  });

  it("sends from the client's own mailbox when the settings name one", async () => {
    const t = transport();
    t.loadCredentials.mockResolvedValue({ ...creds, from: "octa@client.test" });
    await t.send({ ...mail, fromName: "Asha Rao via Command Center" });
    const server = t.servers[0]!;
    expect(server.commands[0]).toBe("EHLO client.test");
    expect(server.commands[2]).toBe("MAIL FROM:<octa@client.test>");
    const headers = headersOf(server.data);
    expect(headers).toContain(
      'From: "Asha Rao via Command Center" <octa@client.test>',
    );
    expect(headers).toMatch(/Message-ID: <[0-9a-f-]+@client\.test>/);
    expect(server.data).not.toContain(MAIL_FROM_ADDRESS);
  });

  it("attaches binary content intact and sanitizes the filename", async () => {
    const t = transport();
    const content = Buffer.from([0, 1, 2, 250, 251, 252, 46, 13, 10, 46]);
    await t.send({
      ...mail,
      attachments: [
        {
          filename: 'bad"\r\nX-Injected: yes.xlsx',
          contentType: "application/vnd.synthetic",
          content,
        },
      ],
    });
    const data = t.servers[0]!.data;
    expect(data).toContain("multipart/mixed");
    expect(data).toContain(`filename="badX-Injected yes.xlsx"`);
    expect(data).not.toContain("\r\nX-Injected");
    const part = data.split("Content-Transfer-Encoding: base64\r\n").at(-1)!;
    const encoded = part.replace(/^\r\n/, "").split("\r\n--")[0]!;
    expect(Buffer.from(encoded.replace(/\r\n/g, ""), "base64")).toEqual(
      content,
    );
    expect(encoded.split("\r\n").every((line) => line.length <= 76)).toBe(true);
  });

  it("encodes non-ASCII subject and sender as RFC 2047", async () => {
    const t = transport();
    const subject = "పరీక్ష ".repeat(30).trim();
    await t.send({ ...mail, subject, fromName: "Café via Command Center" });
    const headers = headersOf(t.servers[0]!.data);
    expect(headers).toContain("Subject: =?UTF-8?B?");
    expect(headers).toContain("From: =?UTF-8?B?");
    const decoded = [
      ...headers
        .slice(headers.indexOf("Subject:"))
        .split("\r\n")
        .filter((line) => /^(Subject:)? ?=\?/.test(line))
        .join("")
        .matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g),
    ]
      .map((m) => Buffer.from(m[1]!, "base64").toString("utf8"))
      .join("");
    expect(decoded).toBe(subject);
    for (const line of headers.split("\r\n"))
      expect(line.length).toBeLessThanOrEqual(78 + "Subject: ".length);
  });

  it.each([
    ["subject", { subject: "x\r\nBcc: evil@synthetic.test" }],
    ["sender", { fromName: "x\r\nBcc: evil@synthetic.test" }],
    ["to", { to: ["x@synthetic.test\r\nRCPT TO:<evil@synthetic.test>"] }],
    ["cc", { cc: ["bad address@synthetic.test"] }],
    ["no recipients", { to: [], cc: [], bcc: [] }],
  ])("refuses injection or invalid %s before connecting", async (_, change) => {
    const t = transport();
    await expect(t.send({ ...mail, ...change })).rejects.toBeInstanceOf(
      MailUnavailableError,
    );
    expect(t.connect).not.toHaveBeenCalled();
  });

  it("fails closed without connecting when the parameter is absent", async () => {
    const connect = vi.fn();
    const send = createSmtpTransport({
      connect,
      loadCredentials: async () => {
        throw Object.assign(new Error("not found"), {
          name: "ParameterNotFound",
        });
      },
    });
    await expect(send(mail)).rejects.toBeInstanceOf(MailUnavailableError);
    expect(connect).not.toHaveBeenCalled();
  });

  it("caches only completed credentials and reloads after a rejected login", async () => {
    const t = transport();
    await t.send(mail);
    await t.send(mail);
    expect(t.loadCredentials).toHaveBeenCalledTimes(1);
    const rejected = transport({ reject: { AUTH: "535 5.7.8 bad login" } });
    await expect(rejected.send(mail)).rejects.toBeInstanceOf(
      MailUnavailableError,
    );
    await expect(rejected.send(mail)).rejects.toBeInstanceOf(
      MailUnavailableError,
    );
    expect(rejected.loadCredentials).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when any recipient is refused", async () => {
    const t = transport({ reject: { RCPT: "550 5.1.1 no such user" } });
    await expect(t.send(mail)).rejects.toBeInstanceOf(MailUnavailableError);
    expect(t.servers[0]!.commands.map((c) => c.split(" ")[0])).not.toContain(
      "DATA",
    );
  });

  it("treats a dropped connection before end of DATA as definitely unsent", async () => {
    const t = transport({ dropAt: "MAIL" });
    await expect(t.send(mail)).rejects.toBeInstanceOf(MailUnavailableError);
  });

  it("treats a refusal of the finished message as definitely unsent", async () => {
    const t = transport({ afterData: "reject" });
    await expect(t.send(mail)).rejects.toBeInstanceOf(MailUnavailableError);
  });

  it.each(["drop", "silent"] as const)(
    "reports uncertainty, never unavailability, when the peer goes %s after DATA",
    async (afterData) => {
      const t = transport({ afterData });
      const error = await t.send(mail).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MailDeliveryUncertainError);
      expect(error).not.toBeInstanceOf(MailUnavailableError);
    },
  );

  it("times out a silent greeting as definitely unsent", async () => {
    const send = createSmtpTransport({
      loadCredentials: async () => creds,
      connect: async () =>
        new Duplex({
          read() {},
          write(_c, _e, done) {
            done();
          },
        }),
      commandTimeoutMs: 20,
    });
    await expect(send(mail)).rejects.toBeInstanceOf(MailUnavailableError);
  });

  it("logs no credentials, addresses, subject or body in any outcome", async () => {
    const lines: string[] = [];
    for (const level of ["log", "warn", "error", "info"] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    const errors: unknown[] = [];
    await transport().send(mail);
    for (const behaviour of [
      { reject: { AUTH: "535 no" } },
      { reject: { RCPT: "550 to@synthetic.test unknown" } },
      { afterData: "reject" },
      { afterData: "drop" },
    ] as Behaviour[])
      await transport(behaviour)
        .send(mail)
        .catch((e: unknown) => errors.push(e));
    const seen = [
      ...lines,
      ...errors.map((e) => `${(e as Error).message} ${(e as Error).stack}`),
    ].join("\n");
    for (const secret of [
      creds.password,
      creds.user,
      "to@synthetic.test",
      "hidden@synthetic.test",
      mail.subject,
      "Synthetic body",
      "rejected recipient text",
    ])
      expect(seen).not.toContain(secret);
    expect(errors).toHaveLength(4);
  });
});

describe("credential loading", () => {
  const client = (value?: string) => ({
    send: vi.fn(async (...args: unknown[]) => ({
      args,
      Parameter: value === undefined ? undefined : { Value: value },
    })),
  });

  it("reads the decrypted SecureString by the documented name", async () => {
    const ssm = client(JSON.stringify(creds));
    await expect(loadSmtpCredentials(undefined, ssm)).resolves.toEqual(creds);
    const command = ssm.send.mock.calls[0]![0]! as {
      input: { Name: string; WithDecryption: boolean };
    };
    expect(command.input).toEqual({
      Name: SMTP_PARAMETER_NAME,
      WithDecryption: true,
    });
  });

  it.each([
    ["absent value", undefined],
    ["not JSON", "not json"],
    ["missing password", JSON.stringify({ ...creds, password: "" })],
    ["missing host", JSON.stringify({ ...creds, host: undefined })],
    ["plain SMTP port", JSON.stringify({ ...creds, port: 25 })],
    ["STARTTLS port", JSON.stringify({ ...creds, port: 587 })],
    ["host injection", JSON.stringify({ ...creds, host: "a b" })],
    [
      "From with a header",
      JSON.stringify({ ...creds, from: "a@b.test\r\nBcc: x@y.test" }),
    ],
    [
      "From with a name",
      JSON.stringify({ ...creds, from: "Ops <ops@b.test>" }),
    ],
  ])("rejects %s without echoing it", async (_, value) => {
    const error = await loadSmtpCredentials(undefined, client(value)).catch(
      (e: unknown) => e as Error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toContain(creds.password);
  });
});

describe("default transport", () => {
  it("never reaches SSM or the network outside Lambda", async () => {
    await expect(defaultSendMail(mail)).rejects.toBeInstanceOf(
      MailUnavailableError,
    );
  });
});
