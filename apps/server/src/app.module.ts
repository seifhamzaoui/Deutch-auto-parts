import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ClientsController } from './clients.controller';
import { OrderDraftsController, SpecialOrdersController } from './orders.controller';
import { ProductsController } from './products.controller';
import { PurchasesController } from './purchases.controller';
import { DashboardController, JournalController, ProfitsController } from './reports.controller';
import { SalesController } from './sales.controller';
import { SettingsController } from './settings.controller';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { EventsGateway } from './events.gateway';
import { PinController, StockPin } from './pin';
import { PrismaService } from './prisma.service';
import { UsersController } from './users.controller';

@Module({
  controllers: [
    AuthController, UsersController, ProductsController, PurchasesController, ClientsController, SalesController,
    JournalController, ProfitsController, DashboardController, SettingsController,
    PinController, OrderDraftsController, SpecialOrdersController,
  ],
  providers: [PrismaService, AuthService, StockPin, EventsGateway, { provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
