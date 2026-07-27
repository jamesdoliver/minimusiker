import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import LoginBounceNotice from './LoginBounceNotice';
import deMessages from '../../../messages/de.json';

function renderNotice(email: string) {
  return render(
    <NextIntlClientProvider locale="de" messages={deMessages}>
      <LoginBounceNotice email={email} />
    </NextIntlClientProvider>
  );
}

describe('LoginBounceNotice', () => {
  it('explains that no account was found for the given email', () => {
    renderNotice('viktoria-thoele@outlook.de');

    expect(screen.getByText('Kein Konto gefunden')).toBeInTheDocument();
    expect(
      screen.getByText(/viktoria-thoele@outlook\.de/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/registrieren Sie sich zuerst/i)
    ).toBeInTheDocument();
  });

  it('still renders the explanation when no email is provided', () => {
    renderNotice('');

    expect(screen.getByText('Kein Konto gefunden')).toBeInTheDocument();
  });
});
