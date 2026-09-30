const crypto = require('crypto');

const SECRET_KEY = crypto.scryptSync('raksha-setu-secret-password', 'salt', 32);

function encrypt(message) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', SECRET_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(message, 'utf8'), cipher.final()]);
  
  return {
    ciphertext: encrypted,      // Buffer - goes into the `ciphertext` field
    ratchetHeader: iv           // Buffer - goes into the `ratchetHeader` field (repurposed to hold IV)
  };
}

function decrypt(ciphertext, ratchetHeader) {
  const decipher = crypto.createDecipheriv('aes-256-cbc', SECRET_KEY, ratchetHeader);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

module.exports = { encrypt, decrypt };

// TEMP TEST
const result = encrypt("Meet at the base at 5pm");
console.log("Ciphertext:", result.ciphertext);
console.log("Ratchet Header (IV):", result.ratchetHeader);

const original = decrypt(result.ciphertext, result.ratchetHeader);
console.log("Decrypted:", original);
