import React, { useState, useEffect } from 'react';
import {
  Mail,
  Send,
  User,
  MessageSquare,
  CheckCircle2,
  AlertCircle,
  Menu,
  X,
} from 'lucide-react';
import { SITE_NAME } from '../config/site';
import { trackEvent } from '../utils/analytics';

const NAV_ITEMS = [
  { label: 'Home', path: '/', isActive: false },
  { label: 'Marcas', path: '/brands/ranking', isActive: false },
  { label: 'Ranking en vivo', path: '/ranking', isActive: false },
  { label: 'Canales', path: '/channels', isActive: false },
  // { label: 'Streams', path: '/streams', isActive: false },
  // { label: 'Superchats', path: '/superchats', isActive: false },
  // { label: 'Face-Off', path: '/face-off', isActive: false },
];

const CONTACT_REASONS = [
  'Consulta general',
  'Reporte de audiencia',
  'Sumar un canal al monitoreo',
  'Publicidad / Sponsors',
  'Prensa / Medios',
  'Reportar un error o sugerencia',
  'Otro motivo',
];

interface ContactV2PageProps {
  onBack?: () => void;
  onNavigate: (path: string) => void;
  initialReason?: string;
}

export const ContactV2Page: React.FC<ContactV2PageProps> = ({
  onBack,
  onNavigate,
  initialReason,
}) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState(() =>
    initialReason && CONTACT_REASONS.includes(initialReason)
      ? initialReason
      : CONTACT_REASONS[0]
  );
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState(''); // Honeypot anti-spam
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (initialReason && CONTACT_REASONS.includes(initialReason)) {
      setSubject(initialReason);
    }
  }, [initialReason]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleNavClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const trimmedMessage = message.trim();

    if (!trimmedName || !trimmedEmail || !trimmedMessage) {
      setErrorMessage('Por favor completá todos los campos obligatorios.');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmedEmail)) {
      setErrorMessage('Por favor ingresá un correo electrónico válido.');
      return;
    }

    setIsSubmitting(true);

    try {
      const response = await fetch('/api/contact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Client': 'streamingargy',
        },
        body: JSON.stringify({
          name: trimmedName,
          email: trimmedEmail,
          subject,
          message: trimmedMessage,
          website,
        }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok || data.ok === false) {
        throw new Error(
          data.error || 'No se pudo enviar el mensaje en este momento. Intentá nuevamente.'
        );
      }

      trackEvent('contact_form_submit', {
        event_category: 'engagement',
        event_label: subject,
      });

      setIsSuccess(true);
      setName('');
      setEmail('');
      setMessage('');
    } catch (err: any) {
      setErrorMessage(
        err?.message || 'Ocurrió un error al enviar tu mensaje. Por favor intentá nuevamente.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F5F2] text-[#111111] font-['Outfit',system-ui,sans-serif] antialiased selection:bg-[#FFF1E8] selection:text-[#B33F00]">
      <div className="w-full max-w-[1440px] mx-auto px-4 sm:px-8 pt-4 pb-16">
        {/* TOP PILL NAVBAR */}
        <header className="relative">
          <nav
            aria-label="Navegación principal"
            className="flex items-center justify-between gap-4 bg-[#0E0E0E] rounded-full py-2.5 pr-3 pl-5 sm:pl-7"
          >
            <a
              href="/"
              onClick={(e) => handleNavClick(e, '/')}
              className="flex items-center gap-2.5 text-white font-bold text-[19px] sm:text-[20px] tracking-[-0.01em] whitespace-nowrap shrink-0"
            >
              <span
                aria-hidden="true"
                className="w-[26px] h-[26px] rounded-full bg-[#FF6A13] inline-block shrink-0 shadow-[inset_0_0_0_7px_#FF6A13,inset_0_0_0_10px_#0E0E0E]"
              />
              <span>StreamingArgy</span>
            </a>

            <div className="hidden lg:flex items-center gap-1.5 text-[15px]">
              {NAV_ITEMS.map((item) => (
                <a
                  key={item.path}
                  href={item.path}
                  onClick={(e) => handleNavClick(e, item.path)}
                  className="text-[#dddddd] hover:text-white px-4 py-2.5 rounded-full transition-colors whitespace-nowrap"
                >
                  {item.label}
                </a>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSubject('Reporte de audiencia')}
                className="hidden sm:inline-flex items-center justify-center bg-[#FF6A13] hover:bg-[#e85c08] text-white font-semibold text-[15px] px-[22px] py-3 rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Solicitar reporte
              </button>

              <button
                type="button"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                aria-label={mobileMenuOpen ? 'Cerrar menú' : 'Abrir menú'}
                aria-expanded={mobileMenuOpen}
                className="lg:hidden inline-flex items-center justify-center w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
              >
                {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
            </div>
          </nav>

          {/* Mobile Drawer */}
          {mobileMenuOpen && (
            <div className="lg:hidden mt-3 bg-[#0E0E0E] rounded-[28px] p-4 border border-white/10 flex flex-col gap-1.5 shadow-lg">
              {NAV_ITEMS.map((item) => (
                <a
                  key={item.path}
                  href={item.path}
                  onClick={(e) => handleNavClick(e, item.path)}
                  className="text-[#dddddd] hover:text-white hover:bg-white/10 px-4 py-2.5 rounded-full text-[15px] transition-colors"
                >
                  {item.label}
                </a>
              ))}
            </div>
          )}
        </header>

        <main className="pt-7 px-1 sm:px-2">
          {/* Back Pill */}
          {onBack && (
            <div className="mb-7">
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-2 font-medium text-[15px] sm:text-[16px] bg-white hover:bg-[#F1EEE9] border border-[#E4E0DA] rounded-full px-[18px] py-2.5 transition-colors cursor-pointer"
              >
                ← Volver
              </button>
            </div>
          )}

          {/* 2-Column Editorial Layout */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)] gap-8 lg:gap-12 items-start">
            {/* LEFT INTRO COLUMN */}
            <div className="space-y-6 lg:pt-2">
              <div className="space-y-3">
                <p className="text-[14px] font-medium text-[#555555]">
                  Contacto directo · {SITE_NAME}
                </p>

                <h1 className="text-[36px] sm:text-[48px] leading-[1.04] font-bold tracking-[-0.02em] text-[#111111] text-balance">
                  Contacto
                </h1>

                <p className="text-[17px] sm:text-[19px] leading-[1.45] text-[#444444] max-w-[490px]">
                  Escribinos para solicitar un reporte de audiencia y pauta, sumar un canal al
                  monitoreo o enviarnos cualquier consulta.
                </p>
              </div>

              <ol className="list-none p-0 space-y-5 pt-2">
                <li className="flex gap-3.5 items-start">
                  <span className="flex-none w-[34px] h-[34px] rounded-full bg-[#FF6A13] text-white flex items-center justify-center font-bold text-[15px]">
                    1
                  </span>
                  <div className="text-[15px] sm:text-[16px] leading-[1.4] text-[#444444]">
                    <div className="font-semibold text-[#111111]">Reportes de audiencia</div>
                    Auditoría de PNTs, menciones comerciales y audiencia concurrente para marcas y
                    agencias.
                  </div>
                </li>

                <li className="flex gap-3.5 items-start">
                  <span className="flex-none w-[34px] h-[34px] rounded-full bg-[#FF6A13] text-white flex items-center justify-center font-bold text-[15px]">
                    2
                  </span>
                  <div className="text-[15px] sm:text-[16px] leading-[1.4] text-[#444444]">
                    <div className="font-semibold text-[#111111]">Sumar un canal</div>
                    ¿Querés que relevemos un canal argentino de YouTube? Pasános el link en el
                    mensaje.
                  </div>
                </li>

                <li className="flex gap-3.5 items-start">
                  <span className="flex-none w-[34px] h-[34px] rounded-full bg-[#FF6A13] text-white flex items-center justify-center font-bold text-[15px]">
                    3
                  </span>
                  <div className="text-[15px] sm:text-[16px] leading-[1.4] text-[#444444]">
                    <div className="font-semibold text-[#111111]">Prensa, sponsors y soporte</div>
                    Respondemos directo a tu correo con los datos o información que necesites.
                  </div>
                </li>
              </ol>
            </div>

            {/* RIGHT FORM CARD */}
            <div className="bg-white rounded-[28px] border border-[#E4E0DA] p-6 sm:p-9">
              {isSuccess ? (
                <div className="py-10 text-center space-y-4">
                  <div className="w-16 h-16 rounded-full bg-[#ECFDF3] border border-[#067647]/20 text-[#067647] flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>
                  <h2 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.01em] text-[#111111]">
                    ¡Mensaje enviado con éxito!
                  </h2>
                  <p className="text-[15px] sm:text-[16px] text-[#555555] max-w-md mx-auto leading-relaxed">
                    Recibimos tu consulta correctamente. Nuestro equipo la revisará y te responderá
                    al correo electrónico que nos indicaste.
                  </p>
                  <div className="pt-4 flex items-center justify-center gap-3 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setIsSuccess(false)}
                      className="px-6 py-3 rounded-full bg-[#F1EEE9] hover:bg-[#E4E0DA] text-[#111111] text-[15px] font-semibold transition-colors cursor-pointer"
                    >
                      Enviar otro mensaje
                    </button>
                    {onBack && (
                      <button
                        type="button"
                        onClick={onBack}
                        className="px-6 py-3 rounded-full bg-[#FF6A13] hover:bg-[#e85c08] text-white text-[15px] font-semibold transition-colors cursor-pointer"
                      >
                        Volver
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-6" noValidate>
                  {errorMessage && (
                    <div className="p-4 rounded-[18px] bg-[#FEF2F2] border border-[#B42318]/25 text-[#B42318] text-[14px] font-medium flex items-start gap-2.5">
                      <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                      <span>{errorMessage}</span>
                    </div>
                  )}

                  {/* Honeypot field hidden from real users */}
                  <div className="hidden" aria-hidden="true">
                    <label htmlFor="website-field-v2">Website</label>
                    <input
                      id="website-field-v2"
                      type="text"
                      tabIndex={-1}
                      autoComplete="off"
                      value={website}
                      onChange={(e) => setWebsite(e.target.value)}
                    />
                  </div>

                  {/* Motivo selector chips */}
                  <div>
                    <span className="block text-[13px] font-semibold text-[#555555] mb-2.5">
                      Motivo de contacto
                    </span>
                    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Motivo de contacto">
                      {CONTACT_REASONS.map((reason) => {
                        const isSelected = subject === reason;
                        return (
                          <button
                            key={reason}
                            type="button"
                            role="radio"
                            aria-checked={isSelected}
                            onClick={() => setSubject(reason)}
                            className={`px-3.5 py-2 rounded-full text-[13px] sm:text-[14px] font-medium border transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-[#0E0E0E] text-white border-[#0E0E0E]'
                                : 'bg-[#F7F5F2] hover:bg-[#F1EEE9] text-[#111111] border-[#E4E0DA]'
                            }`}
                          >
                            {reason}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Nombre */}
                    <div>
                      <label
                        htmlFor="contact-v2-name"
                        className="block text-[13px] font-semibold text-[#555555] mb-2"
                      >
                        Nombre o medio *
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-[#777777] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          id="contact-v2-name"
                          type="text"
                          required
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="Tu nombre o canal"
                          className="w-full h-[48px] pl-11 pr-4 rounded-[16px] border border-[#E4E0DA] bg-[#F7F5F2] focus:bg-white text-[15px] text-[#111111] placeholder:text-[#888888] focus:outline-none focus:border-[#0E0E0E] transition-colors"
                        />
                      </div>
                    </div>

                    {/* Email */}
                    <div>
                      <label
                        htmlFor="contact-v2-email"
                        className="block text-[13px] font-semibold text-[#555555] mb-2"
                      >
                        Correo electrónico *
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-[#777777] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          id="contact-v2-email"
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="tu@email.com"
                          className="w-full h-[48px] pl-11 pr-4 rounded-[16px] border border-[#E4E0DA] bg-[#F7F5F2] focus:bg-white text-[15px] text-[#111111] placeholder:text-[#888888] focus:outline-none focus:border-[#0E0E0E] transition-colors"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Mensaje */}
                  <div>
                    <label
                      htmlFor="contact-v2-message"
                      className="block text-[13px] font-semibold text-[#555555] mb-2"
                    >
                      Mensaje *
                    </label>
                    <div className="relative">
                      <MessageSquare className="w-4 h-4 text-[#777777] absolute left-4 top-4 pointer-events-none" />
                      <textarea
                        id="contact-v2-message"
                        rows={5}
                        required
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        placeholder={
                          subject === 'Reporte de audiencia'
                            ? 'Canales, programas o marcas que querés analizar...'
                            : 'Escribí tu consulta, propuesta o el link del canal de YouTube que te gustaría sumar...'
                        }
                        className="w-full pl-11 pr-4 py-3.5 rounded-[18px] border border-[#E4E0DA] bg-[#F7F5F2] focus:bg-white text-[15px] text-[#111111] placeholder:text-[#888888] focus:outline-none focus:border-[#0E0E0E] transition-colors resize-y"
                      />
                    </div>
                  </div>

                  <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <p className="text-[13px] text-[#666666]">
                      Tus datos se utilizan únicamente para responder a tu consulta.
                    </p>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="inline-flex items-center justify-center gap-2 px-7 py-3.5 rounded-full bg-[#FF6A13] hover:bg-[#e85c08] disabled:opacity-60 text-white font-semibold text-[15px] transition-colors cursor-pointer shrink-0"
                    >
                      <Send className="w-4 h-4" />
                      <span>{isSubmitting ? 'Enviando mensaje...' : 'Enviar mensaje'}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
};
