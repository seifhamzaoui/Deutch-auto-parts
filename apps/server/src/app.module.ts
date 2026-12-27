import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { EventsGateway } from './events.gateway';
import { PrismaService } from './prisma.service';
import { UsersController } from './users.controller';

@Module({
  controllers: [AuthController, UsersController],
  providers: [PrismaService, AuthService, EventsGateway, { provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
