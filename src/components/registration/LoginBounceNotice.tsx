'use client';

import { useTranslations } from 'next-intl';

interface LoginBounceNoticeProps {
  email?: string;
}

/**
 * Shown at the top of /register when a parent arrives here after a failed
 * login (no account found for their email). Without this notice the redirect
 * is silent and parents read it as "login is broken".
 */
export default function LoginBounceNotice({ email }: LoginBounceNoticeProps) {
  const t = useTranslations('registration.loginBounce');

  return (
    <div
      role="status"
      className="mb-8 bg-amber-50 border border-amber-200 rounded-lg p-4 flex items-start gap-3"
    >
      <svg
        className="h-6 w-6 text-amber-500 flex-shrink-0 mt-0.5"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
      <div>
        <h2 className="font-semibold text-amber-900">{t('title')}</h2>
        <p className="text-sm text-amber-800 mt-1">
          {email ? t('messageWithEmail', { email }) : t('message')}
        </p>
      </div>
    </div>
  );
}
