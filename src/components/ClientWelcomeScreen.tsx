import React, { useState, useEffect } from 'react';
import { User, Mail, Search, ChevronDown, Lock, Eye, EyeOff, ArrowRight, ShieldCheck, X } from 'lucide-react';
import { ClientProfile, SystemConfig } from '../types';
import { StorageService } from '../services/storage';
import { formatPhone, formatCPF, isValidCPF, getCleanWhatsappNumber } from '../utils/format';
import { WhatsAppIcon } from './WhatsAppIcon';
import { TurnstileWidget, isTurnstileEnabled } from './TurnstileWidget';
import { PassengerTermsContractModal } from './PassengerTermsContractModal';
import { PasswordRecoveryModal } from './PasswordRecoveryModal';
import {
  PASSENGER_TERMS_AFFIRMATIVE_TEXT,
  PASSENGER_TERMS_CONTRACT_ID,
  PASSENGER_TERMS_CONTRACT_VERSION
} from '../utils/passengerTermsContract';
import { buildTermsAcceptancePayload } from '../utils/contractMarkdownParser';

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: { access_token?: string; error?: string; error_description?: string }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => {
            requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
          };
        };
      };
    };
  }
}

let googleGsiScriptPromise: Promise<void> | null = null;

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.google?.accounts?.oauth2?.initTokenClient) return Promise.resolve();
  if (googleGsiScriptPromise) return googleGsiScriptPromise;

  googleGsiScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-kavro-gsi="1"]') as HTMLScriptElement | null;
    if (existing) {
      if (window.google?.accounts?.oauth2?.initTokenClient) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          googleGsiScriptPromise = null;
          existing.remove();
          reject(new Error('Falha ao carregar SDK do Google'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.setAttribute('data-kavro-gsi', '1');
    script.onload = () => resolve();
    script.onerror = () => {
      googleGsiScriptPromise = null;
      script.remove();
      reject(new Error('Falha ao carregar SDK do Google'));
    };
    document.head.appendChild(script);
  });

  return googleGsiScriptPromise;
}

const GOOGLE_AUTH_UI_ENABLED = import.meta.env.VITE_ENABLE_GOOGLE_LOGIN === 'true';

interface ClientWelcomeScreenProps {
  config: SystemConfig;
  onAuthSuccess: (client: ClientProfile) => void;
  onOpenTerms?: () => void;
}

export const ClientWelcomeScreen: React.FC<ClientWelcomeScreenProps> = ({
  config,
  onAuthSuccess,
  onOpenTerms,
}) => {
  const [phone, setPhone] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Estados dos fluxos secundários (Uber style bottom sheet / modal)
  const [activeModal, setActiveModal] = useState<
    'password_login' | 'register_new' | 'email_login' | 'find_account' | 'google_complete' | 'complete_contact' | null
  >(null);

  // Dados para login com senha
  const [existingClientName, setExistingClientName] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Dados para novo cadastro
  const [regName, setRegName] = useState('');
  const [regDocument, setRegDocument] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regAcceptedTerms, setRegAcceptedTerms] = useState(false);

  // Dados para login por e-mail
  const [emailIdentifier, setEmailIdentifier] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailRegPhone, setEmailRegPhone] = useState('');
  const [isEmailRegister, setIsEmailRegister] = useState(false);
  const [emailRegAcceptedTerms, setEmailRegAcceptedTerms] = useState(false);

  // Completar CPF, telefone ou e-mail faltante em contas antigas após login
  const [pendingContactAuth, setPendingContactAuth] = useState<{
    client: ClientProfile;
    password: string;
  } | null>(null);
  const [contactName, setContactName] = useState('');
  const [contactDocument, setContactDocument] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');

  // Dados para Login / Cadastro via Google OAuth
  const [googleClientId, setGoogleClientId] = useState(() =>
    String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim()
  );
  const [googleLoading, setGoogleLoading] = useState(false);
  const [googleSession, setGoogleSession] = useState<{
    accessToken: string;
    email: string;
    name: string;
    picture?: string;
  } | null>(null);
  const [googleName, setGoogleName] = useState('');
  const [googleDocument, setGoogleDocument] = useState('');
  const [googlePhone, setGooglePhone] = useState('');
  const [googleAcceptedTerms, setGoogleAcceptedTerms] = useState(false);

  const [isTermsModalOpen, setIsTermsModalOpen] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  useEffect(() => {
    setTurnstileToken(null);
    setTurnstileResetKey(k => k + 1);
  }, [activeModal, isEmailRegister]);

  // Pre-carrega Client ID e SDK Google Identity Services quando botão Google estiver habilitado
  useEffect(() => {
    if (!GOOGLE_AUTH_UI_ENABLED) return;
    let active = true;
    (async () => {
      if (!googleClientId) {
        const cfg = await StorageService.getAuthConfig();
        if (active && cfg.googleClientId) {
          setGoogleClientId(cfg.googleClientId);
        }
      }
      await loadGoogleIdentityScript().catch(() => {});
    })();
    return () => {
      active = false;
    };
  }, []);

  // Formata telefone enquanto digita
  const handlePhoneInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg('');
    const formatted = formatPhone(e.target.value);
    setPhone(formatted);
  };

  // Clique em "Continuar" após digitar telefone
  const handlePhoneSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg('');

    const cleanDigits = phone.replace(/\D/g, '');
    if (cleanDigits.length < 10) {
      setErrorMsg('Informe um número de telefone com DDD válido (ex: 48 99691-5303).');
      return;
    }

    setIsLoading(true);
    try {
      const check = await StorageService.checkClientExists(cleanDigits);
      setIsLoading(false);

      if (check.exists) {
        setExistingClientName(check.firstName || check.name || 'Passageiro');
        setLoginPassword('');
        setErrorMsg(
          check.hasPassword === false
            ? 'Esta conta ainda não possui senha definida. Clique em "Esqueci minha senha • Redefinir com código" abaixo para criar sua senha com OTP.'
            : ''
        );
        setActiveModal('password_login');
      } else {
        setRegName('');
        setRegDocument('');
        setRegEmail('');
        setRegPassword('');
        setRegAcceptedTerms(false);
        setActiveModal('register_new');
      }
    } catch {
      setIsLoading(false);
      // Fallback para novo cadastro
      setRegDocument('');
      setRegAcceptedTerms(false);
      setActiveModal('register_new');
    }
  };

  const finishClientLogin = (client: ClientProfile, usedPassword: string) => {
    const cleanEmail = String(client.email || '').trim().toLowerCase();
    const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail);
    const cleanPhoneDigits = String(client.phone || '').replace(/\D/g, '');
    const hasRealPhone = cleanPhoneDigits.length >= 10 && cleanPhoneDigits !== '48999990000';
    const hasValidCpf = isValidCPF(client.document);

    if (!hasValidEmail || !hasRealPhone || !hasValidCpf) {
      setPendingContactAuth({ client, password: usedPassword });
      setContactName(client.name || '');
      setContactDocument(hasValidCpf ? formatCPF(client.document) : '');
      setContactPhone(hasRealPhone ? formatPhone(client.phone) : phone);
      setContactEmail(hasValidEmail ? cleanEmail : '');
      setErrorMsg('');
      setActiveModal('complete_contact');
      return;
    }

    setActiveModal(null);
    onAuthSuccess(client);
  };

  // Confirmação de login com senha
  const handlePasswordLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (!loginPassword) {
      setErrorMsg('Digite sua senha.');
      return;
    }
    if (isTurnstileEnabled() && !turnstileToken) {
      setErrorMsg('Confirme a verificação de segurança anti-robô.');
      return;
    }

    setIsLoading(true);
    const res = await StorageService.loginClient(phone, loginPassword, turnstileToken || undefined);
    setIsLoading(false);

    if (res.ok && res.client) {
      finishClientLogin(res.client, loginPassword);
    } else {
      setErrorMsg(res.error || 'Senha incorreta. Tente novamente.');
      setTurnstileResetKey(k => k + 1);
    }
  };

  // Confirmação de novo cadastro
  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const cleanEmail = regEmail.trim().toLowerCase();
    if (!regName.trim()) {
      setErrorMsg('Informe seu nome completo.');
      return;
    }
    if (!isValidCPF(regDocument)) {
      setErrorMsg('Informe um CPF válido com 11 dígitos.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Informe um endereço de e-mail válido.');
      return;
    }
    if (!regPassword || regPassword.length < 4) {
      setErrorMsg('Crie uma senha de acesso com no mínimo 4 caracteres.');
      return;
    }
    if (!regAcceptedTerms) {
      setErrorMsg('Marque que concorda com os Termos de Uso para concluir o cadastro.');
      return;
    }
    if (isTurnstileEnabled() && !turnstileToken) {
      setErrorMsg('Confirme a verificação de segurança anti-robô.');
      return;
    }

    setIsLoading(true);
    const termsAcceptance = buildTermsAcceptancePayload(
      PASSENGER_TERMS_CONTRACT_ID,
      PASSENGER_TERMS_CONTRACT_VERSION,
      PASSENGER_TERMS_AFFIRMATIVE_TEXT
    );
    const res = await StorageService.registerClient({
      name: regName.trim(),
      phone: phone,
      email: cleanEmail,
      document: regDocument.trim(),
      password: regPassword,
      termsAcceptedAt: termsAcceptance.acceptedAtClient,
      termsAcceptance,
      turnstileToken: turnstileToken || undefined,
    });
    setIsLoading(false);

    if (res.ok && res.client) {
      setActiveModal(null);
      onAuthSuccess(res.client);
    } else {
      setErrorMsg(res.error || 'Não foi possível concluir o cadastro.');
      setTurnstileResetKey(k => k + 1);
    }
  };

  // Login por E-mail
  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const cleanEmail = emailIdentifier.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Digite um endereço de e-mail válido.');
      return;
    }
    if (!emailPassword || emailPassword.length < 4) {
      setErrorMsg('A senha deve ter no mínimo 4 caracteres.');
      return;
    }
    if (isEmailRegister) {
      if (regName.trim().length < 2) {
        setErrorMsg('Informe seu nome completo.');
        return;
      }
      if (!isValidCPF(regDocument)) {
        setErrorMsg('Informe um CPF válido com 11 dígitos.');
        return;
      }
      const cleanRegPhone = emailRegPhone.replace(/\D/g, '');
      if (cleanRegPhone.length < 10) {
        setErrorMsg('Informe um WhatsApp válido com DDD.');
        return;
      }
      if (!emailRegAcceptedTerms) {
        setErrorMsg('Marque que concorda com os Termos de Uso para cadastrar sua conta.');
        return;
      }
    }
    if (isTurnstileEnabled() && !turnstileToken) {
      setErrorMsg('Confirme a verificação de segurança anti-robô.');
      return;
    }

    if (isEmailRegister) {
      setIsLoading(true);
      const termsAcceptance = buildTermsAcceptancePayload(
        PASSENGER_TERMS_CONTRACT_ID,
        PASSENGER_TERMS_CONTRACT_VERSION,
        PASSENGER_TERMS_AFFIRMATIVE_TEXT
      );
      const res = await StorageService.registerClient({
        name: regName.trim(),
        phone: emailRegPhone.trim(),
        email: cleanEmail,
        document: regDocument.trim(),
        password: emailPassword,
        termsAcceptedAt: termsAcceptance.acceptedAtClient,
        termsAcceptance,
        turnstileToken: turnstileToken || undefined,
      });
      setIsLoading(false);
      if (res.ok && res.client) {
        setActiveModal(null);
        onAuthSuccess(res.client);
      } else {
        setErrorMsg(res.error || 'Erro ao criar conta por e-mail.');
        setTurnstileResetKey(k => k + 1);
      }
    } else {
      setIsLoading(true);
      const res = await StorageService.loginClient(cleanEmail, emailPassword, turnstileToken || undefined);
      setIsLoading(false);
      if (res.ok && res.client) {
        finishClientLogin(res.client, emailPassword);
      } else {
        setErrorMsg(res.error || 'E-mail ou senha incorretos.');
        setTurnstileResetKey(k => k + 1);
      }
    }
  };

  const handleCompleteContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!pendingContactAuth) {
      setActiveModal(null);
      return;
    }
    const cleanPhoneDigits = contactPhone.replace(/\D/g, '');
    const cleanEmail = contactEmail.trim().toLowerCase();
    if (!isValidCPF(contactDocument)) {
      setErrorMsg('Informe um CPF válido com 11 dígitos.');
      return;
    }
    if (cleanPhoneDigits.length < 10 || cleanPhoneDigits === '48999990000') {
      setErrorMsg('Informe um número de WhatsApp válido com DDD.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Informe um endereço de e-mail válido.');
      return;
    }

    setIsLoading(true);
    const res = await StorageService.completeClientContact({
      clientId: pendingContactAuth.client.id,
      password: pendingContactAuth.password,
      name: contactName.trim() || pendingContactAuth.client.name,
      phone: contactPhone.trim(),
      email: cleanEmail,
      document: contactDocument.trim(),
    });
    setIsLoading(false);

    if (res.ok && res.client) {
      setPendingContactAuth(null);
      setActiveModal(null);
      onAuthSuccess(res.client);
    } else {
      setErrorMsg(res.error || 'Não foi possível salvar seus dados de contato.');
    }
  };

  // Login / Cadastro real via Google Identity Services (OAuth2)
  const launchGooglePopup = (resolvedClientId: string) => {
    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2?.initTokenClient) {
      setGoogleLoading(false);
      setErrorMsg('Não foi possível inicializar a janela de login do Google. Recarregue a página.');
      return;
    }

    const tokenClient = oauth2.initTokenClient({
      client_id: resolvedClientId,
      scope: 'openid email profile',
      callback: async (tokenResponse) => {
        if (tokenResponse.error || !tokenResponse.access_token) {
          setGoogleLoading(false);
          setErrorMsg(tokenResponse.error_description || 'Autorização com Google não concluída.');
          return;
        }

        const res = await StorageService.authenticateWithGoogle({
          accessToken: tokenResponse.access_token
        });
        setGoogleLoading(false);

        if (!res.ok) {
          setErrorMsg(res.error || 'Erro ao autenticar com o Google.');
          return;
        }

        if (res.client && !res.needsRegistration) {
          setActiveModal(null);
          onAuthSuccess(res.client);
          return;
        }

        if (res.needsRegistration && res.googleProfile) {
          setGoogleSession({
            accessToken: tokenResponse.access_token,
            email: res.googleProfile.email,
            name: res.googleProfile.name,
            picture: res.googleProfile.picture
          });
          setGoogleName(res.googleProfile.name || '');
          setGoogleDocument(res.googleProfile.existingDocument ? formatCPF(res.googleProfile.existingDocument) : '');
          const prefillPhone = res.googleProfile.existingPhone
            ? formatPhone(res.googleProfile.existingPhone)
            : phone;
          setGooglePhone(prefillPhone || '');
          setGoogleAcceptedTerms(false);
          setErrorMsg('');
          setActiveModal('google_complete');
        }
      },
      error_callback: (err) => {
        setGoogleLoading(false);
        if (err?.type === 'popup_failed_to_open') {
          setErrorMsg('O navegador bloqueou a janela do Google. Permita pop-ups e tente novamente.');
        } else if (err?.type !== 'popup_closed') {
          setErrorMsg('Não foi possível abrir o login do Google. Tente novamente.');
        }
      }
    });

    tokenClient.requestAccessToken({ prompt: 'select_account' });
  };

  const handleGoogleLoginClick = () => {
    if (googleLoading) return;
    setErrorMsg('');
    setGoogleLoading(true);

    if (googleClientId && window.google?.accounts?.oauth2?.initTokenClient) {
      try {
        launchGooglePopup(googleClientId);
      } catch {
        setGoogleLoading(false);
        setErrorMsg('Erro ao iniciar login com o Google.');
      }
      return;
    }

    (async () => {
      try {
        let resolvedClientId = googleClientId;
        if (!resolvedClientId) {
          const cfg = await StorageService.getAuthConfig();
          resolvedClientId = cfg.googleClientId;
          if (resolvedClientId) setGoogleClientId(resolvedClientId);
        }

        if (!resolvedClientId) {
          setGoogleLoading(false);
          setErrorMsg('Login com Google não configurado neste ambiente.');
          return;
        }

        await loadGoogleIdentityScript();
        launchGooglePopup(resolvedClientId);
      } catch {
        setGoogleLoading(false);
        setErrorMsg('Falha ao conectar com os serviços do Google. Verifique sua internet.');
      }
    })();
  };

  const handleCompleteGoogleRegistration = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg('');

    if (!googleSession?.accessToken) {
      setActiveModal(null);
      setErrorMsg('Sessão Google expirada. Clique em Continuar com o Google novamente.');
      return;
    }

    const cleanName = googleName.trim();
    const cleanPhone = googlePhone.replace(/\D/g, '');
    if (cleanName.length < 2) {
      setErrorMsg('Informe seu nome completo.');
      return;
    }
    if (!isValidCPF(googleDocument)) {
      setErrorMsg('Informe um CPF válido com 11 dígitos.');
      return;
    }
    if (cleanPhone.length < 10) {
      setErrorMsg('Informe um WhatsApp válido com DDD para o motorista falar com você.');
      return;
    }
    if (!googleAcceptedTerms) {
      setErrorMsg('Marque que leu e concorda com os Termos de Uso para concluir seu acesso.');
      return;
    }
    if (isTurnstileEnabled() && !turnstileToken) {
      setErrorMsg('Confirme a verificação de segurança anti-robô.');
      return;
    }

    setIsLoading(true);
    const termsAcceptance = buildTermsAcceptancePayload(
      PASSENGER_TERMS_CONTRACT_ID,
      PASSENGER_TERMS_CONTRACT_VERSION,
      PASSENGER_TERMS_AFFIRMATIVE_TEXT
    );
    const res = await StorageService.authenticateWithGoogle({
      accessToken: googleSession.accessToken,
      name: cleanName,
      phone: googlePhone,
      document: googleDocument.trim(),
      termsAcceptance,
      turnstileToken: turnstileToken || undefined
    });
    setIsLoading(false);

    if (res.ok && res.client) {
      setActiveModal(null);
      setGoogleSession(null);
      onAuthSuccess(res.client);
    } else {
      setErrorMsg(res.error || 'Erro ao concluir cadastro com Google.');
      setTurnstileResetKey(k => k + 1);
    }
  };

  const renderCpfInput = (
    value: string,
    onChange: (nextVal: string) => void,
    label = 'CPF *'
  ) => (
    <div>
      <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
        {label}
      </label>
      <input
        type="text"
        inputMode="numeric"
        maxLength={14}
        placeholder="000.000.000-00"
        value={value}
        onChange={(e) => onChange(formatCPF(e.target.value))}
        required
        style={{
          width: '100%', height: 48, padding: '0 14px',
          borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
          fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
        }}
      />
    </div>
  );

  const renderCompactTermsConsent = (checked: boolean, onToggle: (next: boolean) => void) => (
    <div style={{
      backgroundColor: checked ? '#F0FDF4' : '#F8FAFC',
      border: checked ? '1.5px solid #16A34A' : '1px solid #E2E8F0',
      borderRadius: 10,
      padding: '8px 11px',
      marginTop: 2
    }}>
      <label style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontSize: '0.78rem',
        color: '#1F2937',
        cursor: 'pointer',
        lineHeight: 1.35,
        margin: 0
      }}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => { onToggle(e.target.checked); setErrorMsg(''); }}
          style={{ accentColor: '#16A34A', flexShrink: 0, width: 16, height: 16, margin: 0 }}
        />
        <span style={{ textAlign: 'left' }}>
          Li e concordo com os{' '}
          <button
            type="button"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setIsTermsModalOpen(true); }}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              color: '#15803D',
              fontWeight: 700,
              textDecoration: 'underline',
              cursor: 'pointer',
              fontSize: 'inherit',
              textAlign: 'left',
              display: 'inline'
            }}
          >
            Termos de Uso
          </button>
          <span style={{ color: '#64748B', fontSize: '0.72rem' }}> (v{PASSENGER_TERMS_CONTRACT_VERSION})</span>
        </span>
      </label>
    </div>
  );

  return (
    <div style={{
      minHeight: '100dvh',
      backgroundColor: '#FFFFFF',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      color: '#000000',
      position: 'relative',
      overflowX: 'hidden'
    }}>
      {/* Container Mobile Centralizado (Estilo App Uber) */}
      <div style={{
        width: '100%',
        maxWidth: 480,
        backgroundColor: '#FFFFFF',
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100dvh',
        boxSizing: 'border-box'
      }}>

        {/* 1. Cabeçalho com identidade visual Urbre */}
        <div style={{
          width: '100%',
          height: 300,
          position: 'relative',
          overflow: 'hidden',
          background: 'linear-gradient(160deg, #061A44 0%, #0A2358 45%, #0E49B8 100%)'
        }}>
          {/* Malha de ruas sutil */}
          <svg width="100%" height="100%" viewBox="0 0 480 300" preserveAspectRatio="xMidYMid slice" style={{ position: 'absolute', inset: 0, opacity: 0.22 }} aria-hidden="true">
            <g stroke="#5AA2FF" strokeWidth="1" fill="none">
              <path d="M-20 70 L500 30" /><path d="M-20 150 L500 120" /><path d="M-20 230 L500 215" />
              <path d="M60 -10 L90 320" /><path d="M170 -10 L160 320" /><path d="M290 -10 L320 320" /><path d="M400 -10 L380 320" />
            </g>
          </svg>
          {/* Brilho atrás do ícone */}
          <div style={{
            position: 'absolute', top: 30, left: '50%', width: 260, height: 260, transform: 'translateX(-50%)',
            background: 'radial-gradient(circle, rgba(10,108,255,0.55) 0%, rgba(10,108,255,0) 70%)'
          }} />
          {/* Ícone oficial */}
          <img
            src="/urbre-icon.png"
            alt="Urbre"
            style={{
              position: 'absolute', top: 34, left: '50%', transform: 'translateX(-50%)',
              width: 128, height: 128, borderRadius: '50%',
              boxShadow: '0 0 0 6px rgba(255,255,255,0.10), 0 14px 40px rgba(10,108,255,0.55)'
            }}
          />
          {/* Slogan */}
          <div style={{
            position: 'absolute', top: 178, left: 0, right: 0, textAlign: 'center', color: '#FFFFFF'
          }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, letterSpacing: '-0.01em' }}>
              Sua cidade em <span style={{ color: '#5AA2FF' }}>movimento</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginTop: 12 }}>
              {['Corridas', 'Entregas', 'Pix'].map((t) => (
                <span key={t} style={{
                  fontSize: '0.7rem', fontWeight: 700, padding: '5px 12px', borderRadius: 999,
                  color: '#FFFFFF', border: '1px solid rgba(255,255,255,0.28)', background: 'rgba(255,255,255,0.08)',
                  backdropFilter: 'blur(6px)'
                }}>{t}</span>
              ))}
            </div>
          </div>
          {/* Curva de estrada */}
          <svg width="100%" height="60" viewBox="0 0 480 60" preserveAspectRatio="none" style={{ position: 'absolute', bottom: 0, left: 0 }} aria-hidden="true">
            <path d="M0 44 C 140 8, 300 8, 480 36" stroke="#FFFFFF" strokeWidth="3" fill="none" opacity="0.9" />
            <path d="M0 52 C 150 20, 320 22, 480 46" stroke="#0A6CFF" strokeWidth="4" fill="none" />
          </svg>

          {/* Botão sutil de suporte / WhatsApp no topo superior direito */}
          <a
            href={`https://wa.me/${getCleanWhatsappNumber(config.companyWhatsapp)}?text=Ol%C3%A1%2C%20preciso%20de%20ajuda%20no%20app%20Urbre`}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              position: 'absolute',
              top: 14,
              right: 14,
              backgroundColor: 'rgba(255, 255, 255, 0.92)',
              backdropFilter: 'blur(8px)',
              padding: '6px 12px',
              borderRadius: 20,
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              fontSize: '0.72rem',
              fontWeight: 700,
              color: '#15803D',
              textDecoration: 'none',
              boxShadow: '0 2px 8px rgba(0,0,0,0.12)'
            }}
          >
            <WhatsAppIcon size={14} />
            <span>Ajuda</span>
          </a>
        </div>

        {/* 2. Conteúdo Principal */}
        <div style={{
          padding: '24px 20px 32px 20px',
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          backgroundColor: '#FFFFFF',
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          marginTop: -22,
          position: 'relative'
        }}>

          {/* Título Oficial Uber Style */}
          <h1 style={{
            fontSize: '1.5rem',
            fontWeight: 800,
            lineHeight: 1.22,
            letterSpacing: '-0.025em',
            color: '#000000',
            margin: '0 0 20px 0'
          }}>
            Vá a qualquer lugar com o app da <span style={{ color: '#0A6CFF' }}>URBRE</span>.
          </h1>

          {/* Formulário com Telefone */}
          <form onSubmit={handlePhoneSubmit}>
            <div style={{
              display: 'flex',
              gap: 8,
              marginBottom: 12
            }}>
              {/* Seletor de País com Bandeira do Brasil */}
              <button
                type="button"
                style={{
                  width: 86,
                  height: 52,
                  backgroundColor: '#F3F3F3',
                  border: 'none',
                  borderRadius: 10,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  cursor: 'pointer',
                  flexShrink: 0
                }}
              >
                <span style={{ fontSize: '1.25rem' }}>🇧🇷</span>
                <ChevronDown size={14} color="#000000" strokeWidth={2.5} />
              </button>

              {/* Input de Telefone (+55 DDD NÚMERO) */}
              <div style={{
                flex: 1,
                height: 52,
                backgroundColor: '#F3F3F3',
                borderRadius: 10,
                display: 'flex',
                alignItems: 'center',
                padding: '0 16px',
                boxSizing: 'border-box'
              }}>
                <input
                  type="tel"
                  placeholder="+55 (11) 96123-4567"
                  value={phone ? `+55 ${phone}` : ''}
                  onChange={(e) => {
                    const raw = e.target.value.replace('+55', '').trim();
                    handlePhoneInputChange({ target: { value: raw } } as any);
                  }}
                  style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    backgroundColor: 'transparent',
                    fontSize: '1rem',
                    fontWeight: 600,
                    color: '#000000',
                    outline: 'none',
                    fontFamily: 'inherit'
                  }}
                />
                <User size={19} color="#717171" style={{ flexShrink: 0, marginLeft: 8 }} />
              </div>
            </div>

            {errorMsg && (
              <div style={{
                color: '#DC2626',
                fontSize: '0.8rem',
                fontWeight: 600,
                marginBottom: 12,
                padding: '8px 12px',
                backgroundColor: '#FEE2E2',
                borderRadius: 8
              }}>
                {errorMsg}
              </div>
            )}

            {/* Botão principal Continuar */}
            <button
              type="submit"
              disabled={isLoading}
              style={{
                width: '100%',
                height: 52,
                background: 'linear-gradient(135deg, #0A6CFF 0%, #0A2358 100%)',
                boxShadow: '0 8px 20px rgba(10,108,255,0.35)',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: 14,
                fontSize: '0.98rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transition: 'opacity 0.2s',
                opacity: isLoading ? 0.7 : 1
              }}
            >
              {isLoading ? 'Verificando...' : 'Continuar'}
            </button>
          </form>

          {/* Divisor "ou" */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            margin: '20px 0',
            gap: 12
          }}>
            <div style={{ flex: 1, height: 1, backgroundColor: '#E5E7EB' }} />
            <span style={{ fontSize: '0.85rem', color: '#6B7280', fontWeight: 500 }}>ou</span>
            <div style={{ flex: 1, height: 1, backgroundColor: '#E5E7EB' }} />
          </div>

          {/* Botões Sociais / Alternativos */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>

            {/* 1. Continuar com o Google (ocultado temporariamente até ativar origens no Google Cloud) */}
            {GOOGLE_AUTH_UI_ENABLED && (
              <button
                type="button"
                onClick={handleGoogleLoginClick}
                disabled={googleLoading}
                style={{
                  width: '100%',
                  height: 50,
                  backgroundColor: '#F3F3F3',
                  border: 'none',
                  borderRadius: 10,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  fontSize: '0.95rem',
                  fontWeight: 600,
                  color: '#000000',
                  cursor: googleLoading ? 'wait' : 'pointer',
                  opacity: googleLoading ? 0.75 : 1
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                </svg>
                <span>{googleLoading ? 'Conectando ao Google...' : 'Continuar com o Google'}</span>
              </button>
            )}

            {/* 3. Continuar por e-mail */}
            <button
              type="button"
              onClick={() => {
                setErrorMsg('');
                setRegDocument('');
                setEmailIdentifier('');
                setEmailPassword('');
                setEmailRegPhone(phone);
                setEmailRegAcceptedTerms(false);
                setIsEmailRegister(false);
                setActiveModal('email_login');
              }}
              style={{
                width: '100%',
                height: 50,
                backgroundColor: '#F3F3F3',
                border: 'none',
                borderRadius: 10,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                fontSize: '0.95rem',
                fontWeight: 600,
                color: '#000000',
                cursor: 'pointer'
              }}
            >
              <Mail size={18} color="#000000" />
              <span>Continuar por e-mail</span>
            </button>
          </div>

          {/* Divisor "ou" */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            margin: '20px 0',
            gap: 12
          }}>
            <div style={{ flex: 1, height: 1, backgroundColor: '#E5E7EB' }} />
            <span style={{ fontSize: '0.85rem', color: '#6B7280', fontWeight: 500 }}>ou</span>
            <div style={{ flex: 1, height: 1, backgroundColor: '#E5E7EB' }} />
          </div>

          {/* Link Encontrar minha conta */}
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={() => setActiveModal('find_account')}
              style={{
                background: 'none',
                border: 'none',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: '0.95rem',
                fontWeight: 600,
                color: '#000000',
                cursor: 'pointer',
                padding: '8px 12px'
              }}
            >
              <Search size={18} color="#000000" strokeWidth={2.4} />
              <span>Encontrar minha conta</span>
            </button>
          </div>

          {/* Disclaimer Legal Inferior (Idêntico ao Uber) */}
          <p style={{
            fontSize: '0.74rem',
            color: '#6B7280',
            lineHeight: 1.45,
            marginTop: 24,
            marginBottom: 0
          }}>
            Você concorda em receber um código de verificação por mensagem de texto ou WhatsApp.
            Sujeito a cobranças de taxas por uso de dados e envio de mensagens.{' '}
            <button
              type="button"
              onClick={onOpenTerms}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#000000',
                textDecoration: 'underline',
                fontWeight: 600,
                cursor: 'pointer',
                fontSize: 'inherit'
              }}
            >
              Termos e Privacidade.
            </button>
          </p>
        </div>
      </div>

      {/* ── MODAIS UBER STYLE BOTTOM-SHEET ─────────────────── */}

      {/* 1. Modal: Digite sua Senha (Quando o telefone já existe) */}
      {activeModal === 'password_login' && (
        <div style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.55)',
          zIndex: 9999,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center'
        }}>
          <div style={{
            width: '100%',
            maxWidth: 480,
            maxHeight: '92dvh',
            overflowY: 'auto',
            backgroundColor: '#FFFFFF',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            padding: '20px 20px 28px 20px',
            boxSizing: 'border-box'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: '0 0 4px 0', color: '#000000' }}>
                  Olá, {existingClientName}!
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#6B7280', margin: 0 }}>
                  Digite sua senha para acessar sua conta ({phone})
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setActiveModal(null); setErrorMsg(''); }}
                style={{
                  width: 32, height: 32, borderRadius: '50%',
                  backgroundColor: '#F3F4F6', border: 'none',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: '#374151'
                }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handlePasswordLoginSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{
                height: 52,
                backgroundColor: '#F3F3F3',
                borderRadius: 10,
                display: 'flex',
                alignItems: 'center',
                padding: '0 16px'
              }}>
                <Lock size={18} color="#717171" style={{ marginRight: 10 }} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Sua senha"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  autoFocus
                  required
                  style={{
                    flex: 1,
                    height: '100%',
                    border: 'none',
                    backgroundColor: 'transparent',
                    fontSize: '1rem',
                    color: '#000000',
                    outline: 'none'
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#717171' }}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>

              <TurnstileWidget theme="light" onVerify={setTurnstileToken} resetKey={turnstileResetKey} />

              {errorMsg && (
                <div style={{ color: '#DC2626', fontSize: '0.8rem', fontWeight: 600 }}>
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                style={{
                  height: 50,
                  backgroundColor: '#000000',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: 10,
                  fontSize: '1rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                {isLoading ? 'Entrando...' : 'Entrar'}
              </button>

              <div style={{ textAlign: 'center', marginTop: 4 }}>
                <button
                  type="button"
                  onClick={() => setActiveModal('find_account')}
                  style={{
                    background: 'none',
                    border: 'none',
                    fontSize: '0.85rem',
                    color: '#111111',
                    fontWeight: 700,
                    textDecoration: 'underline',
                    cursor: 'pointer'
                  }}
                >
                  Esqueci minha senha • Redefinir com código
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 2. Modal: Criar Nova Conta (Quando o telefone é novo) */}
      {activeModal === 'register_new' && (
        <div style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.55)',
          zIndex: 9999,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center'
        }}>
          <div style={{
            width: '100%',
            maxWidth: 480,
            maxHeight: '92dvh',
            overflowY: 'auto',
            backgroundColor: '#FFFFFF',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            padding: '20px 20px 28px 20px',
            boxSizing: 'border-box'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: '0 0 4px 0', color: '#000000' }}>
                  Crie sua conta
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#6B7280', margin: 0 }}>
                  Informe seu nome para começar a viajar ({phone})
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setActiveModal(null); setErrorMsg(''); }}
                style={{
                  width: 32, height: 32, borderRadius: '50%',
                  backgroundColor: '#F3F4F6', border: 'none',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: '#374151'
                }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleRegisterSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
                  Nome completo
                </label>
                <input
                  type="text"
                  placeholder="Ex: Lucas Pereira"
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  autoFocus
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              {renderCpfInput(regDocument, setRegDocument)}

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
                  E-mail *
                </label>
                <input
                  type="email"
                  placeholder="seuemail@gmail.com"
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
                  Crie sua senha
                </label>
                <input
                  type="password"
                  placeholder="Mínimo 4 caracteres"
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              {renderCompactTermsConsent(regAcceptedTerms, setRegAcceptedTerms)}

              <TurnstileWidget theme="light" onVerify={setTurnstileToken} resetKey={turnstileResetKey} />

              {errorMsg && (
                <div style={{ color: '#DC2626', fontSize: '0.8rem', fontWeight: 600 }}>
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                style={{
                  height: 50,
                  backgroundColor: '#000000',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: 10,
                  fontSize: '1rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  marginTop: 4
                }}
              >
                {isLoading ? 'Cadastrando...' : 'Concluir e Começar a Viajar'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 3. Modal: Login ou Cadastro por E-mail */}
      {activeModal === 'email_login' && (
        <div style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.55)',
          zIndex: 9999,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center'
        }}>
          <div style={{
            width: '100%',
            maxWidth: 480,
            maxHeight: '92dvh',
            overflowY: 'auto',
            backgroundColor: '#FFFFFF',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            padding: '20px 20px 28px 20px',
            boxSizing: 'border-box'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: '0 0 4px 0', color: '#000000' }}>
                  {isEmailRegister ? 'Cadastre-se por e-mail' : 'Entrar por e-mail'}
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#6B7280', margin: 0 }}>
                  Acesse sua conta na URBRE
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setActiveModal(null); setErrorMsg(''); }}
                style={{
                  width: 32, height: 32, borderRadius: '50%',
                  backgroundColor: '#F3F4F6', border: 'none',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: '#374151'
                }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleEmailSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {isEmailRegister && (
                <>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>Nome completo *</label>
                    <input
                      type="text"
                      placeholder="Seu nome completo"
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      required
                      style={{
                        width: '100%', height: 48, padding: '0 14px',
                        borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                        fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                      }}
                    />
                  </div>
                  {renderCpfInput(regDocument, setRegDocument)}
                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>WhatsApp com DDD *</label>
                    <input
                      type="tel"
                      inputMode="tel"
                      placeholder="(48) 99999-9999"
                      value={emailRegPhone}
                      onChange={(e) => setEmailRegPhone(formatPhone(e.target.value))}
                      required
                      style={{
                        width: '100%', height: 48, padding: '0 14px',
                        borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                        fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                      }}
                    />
                  </div>
                </>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>Endereço de E-mail</label>
                <input
                  type="email"
                  placeholder="nome@exemplo.com"
                  value={emailIdentifier}
                  onChange={(e) => setEmailIdentifier(e.target.value)}
                  autoFocus
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>Sua Senha</label>
                <input
                  type="password"
                  placeholder="Sua senha"
                  value={emailPassword}
                  onChange={(e) => setEmailPassword(e.target.value)}
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              {isEmailRegister && renderCompactTermsConsent(emailRegAcceptedTerms, setEmailRegAcceptedTerms)}

              <TurnstileWidget theme="light" onVerify={setTurnstileToken} resetKey={turnstileResetKey} />

              {errorMsg && (
                <div style={{ color: '#DC2626', fontSize: '0.8rem', fontWeight: 600 }}>
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                style={{
                  height: 50,
                  backgroundColor: '#000000',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: 10,
                  fontSize: '1rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  marginTop: 6
                }}
              >
                {isLoading ? 'Carregando...' : isEmailRegister ? 'Cadastrar' : 'Entrar'}
              </button>

              <button
                type="button"
                onClick={() => { setIsEmailRegister(!isEmailRegister); setErrorMsg(''); }}
                style={{ background: 'none', border: 'none', color: '#2563EB', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer', marginTop: 4 }}
              >
                {isEmailRegister ? 'Já tenho conta? Fazer login' : 'Ainda não tem conta? Crie uma agora'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 4. Modal: Completar Cadastro via Google OAuth */}
      {activeModal === 'google_complete' && googleSession && (
        <div style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.55)',
          zIndex: 9999,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center'
        }}>
          <div style={{
            width: '100%',
            maxWidth: 480,
            maxHeight: '92dvh',
            overflowY: 'auto',
            backgroundColor: '#FFFFFF',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            padding: '20px 20px 28px 20px',
            boxSizing: 'border-box'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: '0 0 4px 0', color: '#000000' }}>
                  Concluir acesso com Google
                </h3>
                <p style={{ fontSize: '0.84rem', color: '#6B7280', margin: 0 }}>
                  Só falta seu WhatsApp e aceite dos Termos para chamar corridas
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                style={{
                  width: 32, height: 32, borderRadius: '50%',
                  backgroundColor: '#F3F4F6', border: 'none',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: '#374151'
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 12px',
              borderRadius: 12,
              backgroundColor: '#F8FAFC',
              border: '1px solid #E2E8F0',
              marginBottom: 14
            }}>
              {googleSession.picture ? (
                <img
                  src={googleSession.picture}
                  alt={googleSession.name}
                  style={{ width: 38, height: 38, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                />
              ) : (
                <div style={{
                  width: 38, height: 38, borderRadius: '50%',
                  backgroundColor: '#E2E8F0', color: '#0F172A',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontWeight: 800, flexShrink: 0
                }}>
                  {(googleSession.name || googleSession.email).charAt(0).toUpperCase()}
                </div>
              )}
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#0F172A', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {googleSession.name}
                </div>
                <div style={{ fontSize: '0.76rem', color: '#15803D', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  ✓ {googleSession.email}
                </div>
              </div>
            </div>

            <form onSubmit={handleCompleteGoogleRegistration} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
                  Nome completo
                </label>
                <input
                  type="text"
                  placeholder="Seu nome completo"
                  value={googleName}
                  onChange={(e) => setGoogleName(e.target.value)}
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              {renderCpfInput(googleDocument, setGoogleDocument)}

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
                  WhatsApp com DDD (para contato do motorista)
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  placeholder="(48) 99999-9999"
                  value={googlePhone}
                  onChange={(e) => setGooglePhone(formatPhone(e.target.value))}
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              {renderCompactTermsConsent(googleAcceptedTerms, setGoogleAcceptedTerms)}

              <TurnstileWidget theme="light" onVerify={setTurnstileToken} resetKey={turnstileResetKey} />

              {errorMsg && (
                <div style={{ color: '#DC2626', fontSize: '0.8rem', fontWeight: 600 }}>
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                style={{
                  height: 50,
                  backgroundColor: '#000000',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: 10,
                  fontSize: '1rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                {isLoading ? 'Salvando acesso...' : 'Concluir e entrar'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 4B. Modal: Completar E-mail / WhatsApp Obrigatórios após Login */}
      {activeModal === 'complete_contact' && pendingContactAuth && (
        <div style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.55)',
          zIndex: 9999,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center'
        }}>
          <div style={{
            width: '100%',
            maxWidth: 480,
            maxHeight: '92dvh',
            overflowY: 'auto',
            backgroundColor: '#FFFFFF',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            padding: '20px 20px 28px 20px',
            boxSizing: 'border-box'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ fontSize: '1.22rem', fontWeight: 800, margin: '0 0 4px 0', color: '#000000' }}>
                  Complete seu cadastro
                </h3>
                <p style={{ fontSize: '0.84rem', color: '#6B7280', margin: 0 }}>
                  Para segurança das corridas e termo digital, confirme seu CPF, WhatsApp e E-mail
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setPendingContactAuth(null); setActiveModal(null); setErrorMsg(''); }}
                style={{
                  width: 32, height: 32, borderRadius: '50%',
                  backgroundColor: '#F3F4F6', border: 'none',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: '#374151'
                }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCompleteContactSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
                  Nome completo *
                </label>
                <input
                  type="text"
                  placeholder="Seu nome completo"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              {renderCpfInput(contactDocument, setContactDocument)}

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
                  WhatsApp com DDD *
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  placeholder="(48) 99999-9999"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(formatPhone(e.target.value))}
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#6B7280', fontWeight: 600, marginBottom: 4 }}>
                  E-mail *
                </label>
                <input
                  type="email"
                  placeholder="seuemail@gmail.com"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  required
                  style={{
                    width: '100%', height: 48, padding: '0 14px',
                    borderRadius: 10, border: 'none', backgroundColor: '#F3F3F3',
                    fontSize: '0.95rem', color: '#000', boxSizing: 'border-box', outline: 'none'
                  }}
                />
              </div>

              {errorMsg && (
                <div style={{ color: '#DC2626', fontSize: '0.8rem', fontWeight: 600 }}>
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                style={{
                  height: 50,
                  backgroundColor: '#000000',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: 10,
                  fontSize: '1rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  marginTop: 4
                }}
              >
                {isLoading ? 'Salvando...' : 'Salvar e entrar'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 5. Modal: Recuperar Conta & Senha com Código OTP */}
      <PasswordRecoveryModal
        isOpen={activeModal === 'find_account'}
        role="client"
        initialIdentifier={emailIdentifier.trim() || phone.trim()}
        companyWhatsapp={config.companyWhatsapp}
        onClose={() => setActiveModal(null)}
        onRecovered={(idVal) => {
          if (idVal.includes('@')) {
            setEmailIdentifier(idVal);
            setEmailPassword('');
            setIsEmailRegister(false);
            setActiveModal('email_login');
          } else {
            setPhone(idVal);
            setLoginPassword('');
            setActiveModal('password_login');
          }
        }}
      />

      <PassengerTermsContractModal
        isOpen={isTermsModalOpen}
        onClose={() => setIsTermsModalOpen(false)}
        mode="passenger"
        config={config}
        draftSigner={{
          name: activeModal === 'google_complete' ? googleName : regName,
          cpf: activeModal === 'google_complete' ? googleDocument : regDocument,
          phone: activeModal === 'google_complete' ? googlePhone : activeModal === 'email_login' ? emailRegPhone : phone,
          email: activeModal === 'google_complete' ? googleSession?.email : activeModal === 'email_login' ? emailIdentifier : regEmail
        }}
        onAccept={() => {
          if (activeModal === 'email_login') {
            setEmailRegAcceptedTerms(true);
          } else if (activeModal === 'google_complete') {
            setGoogleAcceptedTerms(true);
          } else {
            setRegAcceptedTerms(true);
          }
          setErrorMsg('');
        }}
      />
    </div>
  );
};

