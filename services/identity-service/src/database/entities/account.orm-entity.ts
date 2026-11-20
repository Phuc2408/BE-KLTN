import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type AccountRole = 'user' | 'admin';
export type AccountStatus = 'active' | 'banned';

@Entity({ name: 'accounts' })
export class AccountOrmEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'student_code', type: 'varchar', length: 120, nullable: true })
  studentCode!: string | null;

  @Column({ name: 'identity_roles', type: 'jsonb', default: () => '\'["Student"]\'::jsonb' })
  identityRoles!: Array<'Admin' | 'Staff' | 'Lecturer' | 'Student'>;

  @Column({ name: 'identity_full_name', type: 'text', nullable: true })
  identityFullName!: string | null;

  @Column({ length: 254, unique: true })
  email!: string;

  @Column({ name: 'password_hash', type: 'text' })
  passwordHash!: string;

  @Column({ name: 'auth_provider', type: 'varchar', length: 16, default: 'local' })
  authProvider!: 'local' | 'ftisu';

  @Column({ name: 'ftisu_issuer', type: 'text', nullable: true })
  ftisuIssuer!: string | null;

  @Column({ name: 'ftisu_subject', type: 'text', nullable: true })
  ftisuSubject!: string | null;

  @Column({ name: 'ftisu_roles', type: 'jsonb', default: () => "'[]'::jsonb" })
  ftisuRoles!: string[];

  @Column({ name: 'first_name', length: 60 })
  firstName!: string;

  @Column({ name: 'last_name', length: 60, default: '' })
  lastName!: string;

  @Column({ type: 'varchar', length: 16, default: 'user' })
  role!: AccountRole;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  status!: AccountStatus;

  @Column({ name: 'banned_at', type: 'timestamptz', nullable: true })
  bannedAt!: Date | null;

  @Column({ name: 'banned_until', type: 'timestamptz', nullable: true })
  bannedUntil!: Date | null;

  @Column({ name: 'ban_reason', type: 'varchar', length: 500, nullable: true })
  banReason!: string | null;

  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * A timed ban lapses without a write, so "banned" means the stored status plus
 * a deadline that has not passed yet.
 */
export function isAccountBanned(account: AccountOrmEntity, now = new Date()): boolean {
  return (
    account.status === 'banned' &&
    (account.bannedUntil === null || account.bannedUntil.getTime() > now.getTime())
  );
}
