import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ContasService } from './contas.service';
import { LoginController } from './login.controller';
import { LoginGuard } from './login.guard';
import { LoginService } from './login.service';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: process.env.ORTUS_JWT_SEGREDO,
        signOptions: { algorithm: 'HS256', issuer: 'ortus' },
        verifyOptions: { algorithms: ['HS256'], issuer: 'ortus' },
      }),
    }),
  ],
  controllers: [LoginController],
  providers: [ContasService, LoginService, { provide: APP_GUARD, useClass: LoginGuard }],
  exports: [ContasService, LoginService],
})
export class LoginModule {}
