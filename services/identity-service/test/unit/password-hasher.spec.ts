import { PasswordHasher } from '../../src/modules/identity/infrastructure/security/password-hasher';

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();

  it('hashes and verifies the correct password', async () => {
    const encodedHash = await hasher.hash('correct horse battery staple');

    expect(encodedHash).not.toContain('correct horse battery staple');
    await expect(hasher.verify('correct horse battery staple', encodedHash)).resolves.toBe(true);
  });

  it('rejects an incorrect password and malformed hashes', async () => {
    const encodedHash = await hasher.hash('correct password');

    await expect(hasher.verify('incorrect password', encodedHash)).resolves.toBe(false);
    await expect(hasher.verify('anything', 'malformed')).resolves.toBe(false);
  });
});
