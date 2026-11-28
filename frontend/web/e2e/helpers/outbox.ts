import fs from 'node:fs';
import path from 'node:path';
import { SENT_DIR } from '../env';

export interface OutboxMail {
  file: string;
  subject: string;
  /** True when the message carries the QR entry pass. */
  hasPass: boolean;
}

/**
 * Emails the API "sent" to one address. The e2e API writes every email as a whole MIME message
 * `<time>_<to>_<subject>.eml` to the run's own SENT_DIR (Email:TestSendDir); the QR pass is the
 * inline image with Content-Id `qrcode`.
 */
export function outboxFor(email: string): OutboxMail[] {
  if (!fs.existsSync(SENT_DIR)) return [];
  const needle = email.toLowerCase();
  return fs
    .readdirSync(SENT_DIR)
    .filter((f) => f.endsWith('.eml') && f.toLowerCase().includes(needle))
    .map((file) => {
      const eml = fs.readFileSync(path.join(SENT_DIR, file), 'utf8');
      return {
        file,
        subject: /^Subject: (.*)$/m.exec(eml)?.[1] ?? '',
        hasPass: /^Content-Id:\s*<qrcode[>@]/im.test(eml),
      };
    });
}

/**
 * The personal nomination link token in the newest email to this address, or null. Bodies may be
 * quoted-printable (soft line breaks, `=3D`) or base64, so both are undone before searching.
 */
export function nominationTokenFor(email: string): string | null {
  const needle = /nomination\/([0-9a-f-]{36})/i;
  for (const m of outboxFor(email).reverse()) {
    const raw = fs.readFileSync(path.join(SENT_DIR, m.file), 'utf8');
    const qp = raw.replace(/=\r?\n/g, '').replace(/=3D/gi, '=');
    const b64 = (raw.match(/^[A-Za-z0-9+/=]{40,}$/gm) ?? [])
      .map((line) => Buffer.from(line, 'base64').toString('utf8'))
      .join('');
    const hit = needle.exec(qp) ?? needle.exec(b64);
    if (hit) return hit[1];
  }
  return null;
}
