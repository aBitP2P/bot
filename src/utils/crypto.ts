import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(password, salt, 100000, 32, 'sha256', (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function encryptData(text: string, password: string): Promise<string> {
  const salt = crypto.randomBytes(16);

  const key = await deriveKey(password, salt);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  
  return `${salt.toString('hex')}:${iv.toString('hex')}:${authTag}:${encrypted}`;
}

export async function decryptData(encryptedString: string, password: string): Promise<string> {
  const parts = encryptedString.split(':');
  if (parts.length !== 4) throw new Error('Formato inválido');
  
  const [saltHex, ivHex, authTagHex, encryptedHex] = parts as [string, string, string, string];
  const key = await deriveKey(password, Buffer.from(saltHex, 'hex'));
  
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  
  return decrypted;
}

export function generateVerificationCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function generateOrderId(): string {
  const rawHex = crypto.randomBytes(8).toString("hex").slice(0, 16);
  return rawHex.match(/.{1,8}/g)!.join("-");
}