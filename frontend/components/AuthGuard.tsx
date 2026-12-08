'use client';

import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import AuthModal from './AuthModal';

// Các trang không cần đăng nhập
const PUBLIC_PATHS = ['/', '/dashboard', '/login'];

function getStatus(): 'ok' | 'guest' | 'expired' {
  const token = localStorage.getItem('token');
  if (!token) return 'guest';
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.exp * 1000 > Date.now() ? 'ok' : 'expired';
  } catch {
    return 'expired';
  }
}

const subscribe = (callback: () => void) => {
  window.addEventListener('storage', callback); // đăng xuất ở tab khác
  return () => window.removeEventListener('storage', callback);
};

export default function AuthGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const status = useSyncExternalStore(subscribe, getStatus, () => 'checking' as const);
  const isPublic = PUBLIC_PATHS.includes(pathname);

  useEffect(() => {
    if (!isPublic && status === 'expired') {
      localStorage.removeItem('token');
      window.location.reload();
    }
  }, [isPublic, status]);

  if (isPublic || status === 'ok') return <>{children}</>;
  if (status !== 'guest') return null;

  return (
    <AuthModal
      isOpen
      onClose={() => router.push('/dashboard')}
      onSuccess={() => window.location.reload()}
    />
  );
}