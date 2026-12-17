import { AlertsModule } from './alerts/alerts.module';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClsModule } from 'nestjs-cls';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { TenantsModule } from './tenants/tenants.module';
import { FeatureFlagModule } from './feature-flag/feature-flag.module';
import { CompanyModule } from './company/company.module';
import { CertificateModule } from './certificate/certificate.module';
import { WpiModule } from './wpi/wpi.module';
import { SbdModule } from './sbd/sbd.module';
import { ResourcesModule } from './resources/resources.module';
import { TurnoverModule } from './turnover/turnover.module';
import { QualificationModule } from './qualification/qualification.module';
import { TenderModule } from './tender/tender.module';
import { AccessModule } from './access/access.module';
import { BidModule } from './bid/bid.module';
import { BankModule } from './bank/bank.module';
import { ProjectModule } from './project/project.module';
import { ErpModule } from './erp/erp.module';
import { ReferencesModule } from './references/references.module';
import { PricingModule } from './pricing/pricing.module';
import { MailModule } from './mail/mail.module';
import { StaffModule } from './staff/staff.module';
import { StorageModule } from './storage/storage.module';
import { EgpModule } from './egp/egp.module';
import { BackupModule } from './backup/backup.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ClsModule.forRoot({ global: true, middleware: { mount: true } }),
    PrismaModule,
    AuthModule,
    AlertsModule,
    UsersModule,
    TenantsModule,
    FeatureFlagModule,
    CompanyModule,
    CertificateModule,
    WpiModule,
    SbdModule,
    ResourcesModule,
    TurnoverModule,
    QualificationModule,
    TenderModule,
    StorageModule,
    EgpModule,
    BackupModule,
    AccessModule,
    PricingModule,
    MailModule,
    StaffModule,
    BidModule,
    BankModule,
    ProjectModule,
    ErpModule,
    ReferencesModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
