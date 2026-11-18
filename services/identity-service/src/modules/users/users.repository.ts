import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccountOrmEntity } from '../../database/entities/account.orm-entity';

@Injectable()
export class UsersRepository {
  constructor(private readonly dataSource: DataSource) {}

  async updateProfile(
    accountId: string,
    firstName: string,
    lastName: string,
    fullName?: string,
  ): Promise<AccountOrmEntity> {
    const repository = this.dataSource.getRepository(AccountOrmEntity);
    await repository.update(accountId, {
      firstName,
      lastName,
      identityFullName: fullName ?? `${firstName} ${lastName}`.trim(),
    });
    return repository.findOneByOrFail({ id: accountId });
  }
}
