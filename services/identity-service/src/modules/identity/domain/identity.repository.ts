import type { Account, AccountRole } from './account';

export const IDENTITY_REPOSITORY = Symbol('IDENTITY_REPOSITORY');

export interface ClientContext {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

export interface NewRefreshSession {
  id: string;
  familyId: string;
  accountId: string;
  tokenHash: string;
  expiresAt: Date;
  context: ClientContext;
}

export type RotatedRefreshSession = Omit<NewRefreshSession, 'familyId' | 'accountId'>;

export type RefreshRotationResult =
  | { kind: 'rotated'; account: Account; sessionId: string }
  | { kind: 'invalid' }
  | { kind: 'reused' }
  | { kind: 'banned'; bannedUntil: Date | null };

export interface IdentityRepository {
  findAccountByEmail(email: string): Promise<Account | null>;
  findAccountById(id: string): Promise<Account | null>;
  createAccount(input: {
    email: string;
    passwordHash: string;
    firstName: string;
    lastName: string;
    role?: AccountRole;
  }): Promise<Account | null>;
  recordLogin(accountId: string, at: Date): Promise<void>;
  updateProfile(accountId: string, firstName: string, lastName: string): Promise<Account>;
  createRefreshSession(input: NewRefreshSession): Promise<void>;
  rotateRefreshSession(input: {
    currentTokenHash: string;
    next: RotatedRefreshSession;
    now: Date;
  }): Promise<RefreshRotationResult>;
  revokeRefreshSession(tokenHash: string, accountId: string, now: Date): Promise<boolean>;
  createPasswordReset(input: {
    accountId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
    context: ClientContext;
  }): Promise<void>;
  consumePasswordReset(input: {
    tokenHash: string;
    passwordHash: string;
    now: Date;
    context: ClientContext;
  }): Promise<boolean>;
}
