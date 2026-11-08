import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthModule } from '../auth/auth.module';
import { FtisuController, FtisuInternalController } from './ftisu.controller';
import { FtisuProvider } from './ftisu.provider';
import { FtisuRepository } from './ftisu.repository';
import { FtisuService } from './ftisu.service';

@Module({
  imports: [AuthModule, JwtModule.register({})],
  controllers: [FtisuController, FtisuInternalController],
  providers: [FtisuProvider, FtisuRepository, FtisuService],
})
export class FtisuModule {}
