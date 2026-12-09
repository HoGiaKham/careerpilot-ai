import { Controller, Get, Patch, Post, Delete, Body, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  async register(@Body() body: any) {
    const { email, password } = body;
    if (!email || !password) {
      throw new BadRequestException('Vui lòng cung cấp đầy đủ email và password!');
    }
    return this.authService.register(email, password);
  }

  @Post('login')
  async login(@Body() body: any) {
    const { email, password } = body;
    if (!email || !password) {
      throw new BadRequestException('Vui lòng nhập email và mật khẩu!');
    }
    return this.authService.login(email, password);
  }

  // ================= THÊM API ĐỔI THẺ SOCIAL =================
  @Post('social')
  async socialLogin(@Body() body: { token: string; name?: string }) {
    if (!body.token) {
      throw new BadRequestException('Vui lòng cung cấp token từ Firebase!');
    }
    return this.authService.socialLogin(body.token, body.name);
  }

    @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@Req() req: any) {
    const account = await this.authService.getAccount(req.user.sub);
    return { ...account, provider: req.user.provider ?? null };
  }

  @Patch('password')
  @UseGuards(JwtAuthGuard)
  async changePassword(@Req() req: any, @Body() body: any) {
    const { currentPassword, newPassword } = body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword) {
      throw new BadRequestException('Vui lòng nhập đầy đủ thông tin mật khẩu!');
    }
    if (newPassword.length < 6) {
      throw new BadRequestException('Mật khẩu mới phải có ít nhất 6 ký tự!');
    }
    return this.authService.changePassword(req.user.sub, currentPassword, newPassword);
  }

  @Delete('user')
  @UseGuards(JwtAuthGuard)
  async deleteAccount(@Req() req: any) {
    return this.authService.deleteAccount(req.user.sub);
  }
}