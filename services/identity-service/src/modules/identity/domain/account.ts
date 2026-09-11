export type AccountRole = 'user' | 'admin';
export type AccountStatus = 'active' | 'banned';

export interface Account {
  id: string;
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  role: AccountRole;
  status: AccountStatus;
  bannedUntil: Date | null;
  banReason: string | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function isAccountBanned(account: Account, now = new Date()): boolean {
  return (
    account.status === 'banned' &&
    (account.bannedUntil === null || account.bannedUntil.getTime() > now.getTime())
  );
}
