import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import { isUuid } from '../../shared/validation';
import type { NotificationListResponseDto } from './conference.types';
import { uniqueEmails } from './emails';

/** Older notices are dropped beyond this many per person. */
const MAX_PER_RECIPIENT = 50;

/**
 * In-app notices for the conference workflow, addressed by email so a student
 * added before they sign up still finds them. They stand in for e-mail, which
 * the backend does not send yet.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly dataSource: DataSource) {}

  async notify(recipients: string[], title: string, body: string, href: string): Promise<void> {
    const emails = uniqueEmails(recipients);
    if (emails.length === 0) return;
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO notifications (recipient_email, title, body, href)
         SELECT email, $2::text, $3::text, $4::text FROM unnest($1::text[]) AS email`,
        [emails, title.slice(0, 300), body, href.slice(0, 500)],
      );
      await manager.query(
        `DELETE FROM notifications WHERE id IN (
           SELECT id FROM (
             SELECT id, row_number() OVER (
               PARTITION BY recipient_email ORDER BY created_at DESC, id
             ) AS position
             FROM notifications WHERE recipient_email = ANY($1::text[])
           ) ranked WHERE position > $2
         )`,
        [emails, MAX_PER_RECIPIENT],
      );
    });
  }

  async list(email: string): Promise<NotificationListResponseDto> {
    const rows = await this.dataSource.query<
      { id: string; title: string; body: string; href: string; createdAt: Date; read: boolean }[]
    >(
      `SELECT id, title, body, href, created_at AS "createdAt", read
       FROM notifications WHERE recipient_email = $1
       ORDER BY created_at DESC, id LIMIT $2`,
      [email.toLowerCase(), MAX_PER_RECIPIENT],
    );
    return {
      notifications: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    };
  }

  /** Marks the given notices read, or all of them when no ids are passed. */
  async markRead(email: string, ids: string[] | undefined): Promise<EmptyResponseDto> {
    if (ids) {
      const valid = ids.filter(isUuid);
      if (valid.length === 0) return {};
      await this.dataSource.query(
        `UPDATE notifications SET read = true
         WHERE recipient_email = $1 AND id = ANY($2::uuid[])`,
        [email.toLowerCase(), valid],
      );
    } else {
      await this.dataSource.query(
        'UPDATE notifications SET read = true WHERE recipient_email = $1 AND NOT read',
        [email.toLowerCase()],
      );
    }
    return {};
  }
}
