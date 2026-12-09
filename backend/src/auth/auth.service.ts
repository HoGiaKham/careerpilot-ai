import {  Injectable, BadRequestException, UnauthorizedException, InternalServerErrorException, Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';

import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private cloudinaryService: CloudinaryService,
  ) {
    if (!getApps().length) {
      initializeApp({
        projectId: process.env.FIREBASE_PROJECT_ID || 'ai-career-copilot-620ac',
      });
    }
  }

    // ================= THÔNG TIN TÀI KHOẢN =================
  async getAccount(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Tài khoản không tồn tại!');
    return { email: user.email, hasPassword: !!user.password, createdAt: user.createdAt };
  }

  // ================= ĐỔI MẬT KHẨU =================
  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Tài khoản không tồn tại!');
    if (!user.password) {
      throw new BadRequestException('Tài khoản Google/Facebook không có mật khẩu để đổi!');
    }

    const isMatching = await bcrypt.compare(currentPassword, user.password);
    if (!isMatching) throw new BadRequestException('Mật khẩu hiện tại không đúng!');

    await this.prisma.user.update({
      where: { id: userId },
      data: { password: await bcrypt.hash(newPassword, 10) },
    });
    return { message: 'Đổi mật khẩu thành công!' };
  }

    // ================= XÓA TÀI KHOẢN =================
  // Xóa vĩnh viễn User trong DB. Resume, JobDescription, AnalysisResult bị xóa theo
  // nhờ onDelete: Cascade (đã có ở FK). Sau đó dọn file Cloudinary và user Firebase.
  async deleteAccount(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Tài khoản không tồn tại hoặc đã bị xóa!');

    // Lấy danh sách file CV TRƯỚC khi xóa DB, vì sau đó sẽ không còn biết URL nữa
    const resumes = await this.prisma.resume.findMany({
      where: { userId, fileUrl: { not: null } },
      select: { fileUrl: true },
    });
    const fileUrls: string[] = [
      ...new Set<string>(resumes.map((r: { fileUrl: string | null }) => r.fileUrl as string)),
    ];

    // DB là nguồn sự thật: xóa trước, nếu lỗi thì dừng và báo lỗi, chưa đụng tới Cloudinary/Firebase
    try {
      await this.prisma.user.delete({ where: { id: userId } });
    } catch (error) {
      this.logger.error(`Xóa user ${userId} thất bại`, error instanceof Error ? error.stack : String(error));
      throw new InternalServerErrorException('Không thể xóa tài khoản do lỗi cơ sở dữ liệu. Vui lòng thử lại sau!');
    }

    // Dọn dẹp phần còn lại theo kiểu best-effort: DB đã xóa xong nên không làm hỏng request
    const cleanup = await Promise.allSettled(
      fileUrls.map((url) => this.cloudinaryService.deleteFile(url)),
    );
    cleanup.forEach((result, i) => {
      if (result.status === 'rejected') {
        this.logger.warn(`Không xóa được file Cloudinary ${fileUrls[i]}: ${String(result.reason)}`);
      }
    });

    if (user.firebaseUid) {
      try {
        await getAuth().deleteUser(user.firebaseUid);
      } catch (error) {
        this.logger.warn(
          `Không xóa được user Firebase ${user.firebaseUid}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return { success: true, message: 'Đã xóa tài khoản và toàn bộ dữ liệu!' };
  }
  
  // ================= ĐĂNG KÝ =================
  async register(email: string, password: string) {
    // Lưu ý: user tìm theo email có thể trả về user tạo từ Social chưa có password
    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });
    
    if (existingUser && existingUser.password) {
      throw new BadRequestException('Email này đã được sử dụng!');
    } else if (existingUser && !existingUser.password) {
      throw new BadRequestException('Email này đã được đăng nhập qua Google/Facebook. Vui lòng đăng nhập bằng Social!');
    }

    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    const newUser = await this.prisma.user.create({
      data: {
        email,
        password: hashedPassword,
      },
    });

    const { password: _, ...userWithoutPassword } = newUser;
    
    return {
      message: 'Đăng ký tài khoản thành công!',
      user: userWithoutPassword,
    };
  }

  // ================= ĐĂNG NHẬP =================
  async login(email: string, pass: string) {
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user || !user.password) {
      throw new UnauthorizedException('Email hoặc mật khẩu không chính xác! (Hoặc tài khoản này dùng Social Login)');
    }

    const isPasswordMatching = await bcrypt.compare(pass, user.password);
    
    if (!isPasswordMatching) {
      throw new UnauthorizedException('Email hoặc mật khẩu không chính xác!');
    }

    const payload = { sub: user.id, email: user.email };
    const accessToken = await this.jwtService.signAsync(payload, {
      secret: process.env.JWT_SECRET,
    });

    const { password, ...userWithoutPassword } = user;
    
    return {
      message: 'Đăng nhập thành công!',
      accessToken,
      user: userWithoutPassword,
    };
  }

// ================= ĐĂNG NHẬP SOCIAL (Google/Facebook) =================
  async socialLogin(firebaseToken: string, providedName?: string) {
    try {
      const decodedToken = await getAuth().verifyIdToken(firebaseToken);
      
      const uid = decodedToken.uid; 
      const email = decodedToken.email; 
      const name = providedName || decodedToken.name || decodedToken.firebase?.sign_in_provider || null; // 👈 LẤY TÊN TỪ GOOGLE/FACEBOOK

      // 2. TÌM THEO FIREBASE UID TRƯỚC
      let user = await this.prisma.user.findUnique({
        where: { firebaseUid: uid },
      });

      // 3. Nếu chưa có theo UID, tìm theo email để link tài khoản
      if (!user && email) {
        user = await this.prisma.user.findUnique({
          where: { email },
        });

        if (user) {
          // Link tài khoản và tiện tay lưu luôn cái tên nếu DB đang trống
          user = await this.prisma.user.update({
            where: { id: user.id },
            data: { 
              firebaseUid: uid,
              name: user.name || name // Chỉ update nếu trước đó chưa có tên
            },
          });
        }
      }

      // 4. Nếu hoàn toàn là người mới -> Tạo tài khoản mới
      if (!user) {
        user = await this.prisma.user.create({
          data: {
            firebaseUid: uid,
            email: email || null,
            password: null,
            name: name, // 👈 LƯU TÊN VÀO DATABASE
          },
        });
      } else if (!user.name && name) {
        // Trường hợp user cũ (đã có từ trước) nhưng chưa có tên, ta cập nhật thêm
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: { name },
        });
      }

      // 5. Cấp Thẻ nội bộ (JWT) cho user
      // Ưu tiên hiển thị tên thật -> Nếu không có thì lấy phần đầu của email -> Nếu không có nữa mới lấy UID
      const displayIdentifier = user.name || (user.email ? user.email.split('@')[0] : user.firebaseUid || user.id);
      
      const payload = {
        sub: user.id,
        email: user.email,
        name: displayIdentifier,
        provider: decodedToken.firebase?.sign_in_provider,
      };
      
      const accessToken = await this.jwtService.signAsync(payload, {
        secret: process.env.JWT_SECRET,
      });

      return { 
        accessToken,
        user: { id: user.id, email: user.email, name: displayIdentifier }
      };
    } catch {
      throw new UnauthorizedException('Thẻ Firebase không hợp lệ hoặc đã hết hạn');
    }
  }
}