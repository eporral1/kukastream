import React, { useState } from 'react';
import { Menu, X } from 'lucide-react';

interface B2BHeaderProps {
  activeRoute: 'home2' | 'medicion2';
  onNavigate: (path: string) => void;
  onRequestReport: () => void;
}

export const B2BHeader: React.FC<B2BHeaderProps> = ({
  activeRoute,
  onNavigate,
  onRequestReport,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems = [
    { label: 'Inicio', href: '/home2', active: activeRoute === 'home2' },
    { label: 'Medición de ejemplo', href: '/medicion2', active: activeRoute === 'medicion2' },
    { label: 'Ranking de marcas', href: '/brands/ranking', active: false },
    { label: 'Canales', href: '/channels', active: false },
  ];

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(href);
  };

  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand Wordmark */}
          <a
            href="/home2"
            onClick={(e) => handleLinkClick(e, '/home2')}
            className="b2b-display text-lg font-extrabold tracking-tight text-slate-950 hover:text-blue-700 transition-colors whitespace-nowrap shrink-0"
          >
            Streaming Argy
          </a>

          {/* Zone 2: Navigation Links (Desktop) */}
          <nav
            aria-label="Navegación principal"
            className="hidden md:flex items-center gap-7"
          >
            {navItems.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={(e) => handleLinkClick(e, item.href)}
                className={`text-sm font-medium whitespace-nowrap shrink-0 py-5 border-b-2 transition-colors ${
                  item.active
                    ? 'text-slate-950 border-slate-950 font-semibold'
                    : 'text-slate-600 border-transparent hover:text-slate-950'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          {/* Zone 3: Single Primary CTA + Mobile Toggle */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onRequestReport();
              }}
              className="hidden sm:inline-flex items-center justify-center px-4 py-2 bg-slate-950 hover:bg-blue-700 text-white text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Solicitar reporte
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className="md:hidden p-2 text-slate-700 hover:text-slate-950 border border-slate-200 rounded-md cursor-pointer"
              aria-label={mobileMenuOpen ? 'Cerrar menú' : 'Abrir menú'}
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Menu Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden bg-white border-t border-slate-200 px-4 py-4 space-y-1">
          {navItems.map((item) => (
            <a
              key={item.href}
              href={item.href}
              onClick={(e) => handleLinkClick(e, item.href)}
              className={`block px-3 py-2.5 text-sm rounded-md ${
                item.active
                  ? 'bg-slate-100 text-slate-950 font-semibold'
                  : 'text-slate-700 hover:bg-slate-50 font-medium'
              }`}
            >
              {item.label}
            </a>
          ))}
          <div className="pt-3 mt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onRequestReport();
              }}
              className="w-full px-4 py-2.5 bg-slate-950 hover:bg-blue-700 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
            >
              Solicitar reporte
            </button>
          </div>
        </div>
      )}
    </header>
  );
};

interface B2BFooterProps {
  onNavigate: (path: string) => void;
}

export const B2BFooter: React.FC<B2BFooterProps> = ({ onNavigate }) => {
  const handleLink = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <footer className="bg-white border-t border-slate-200 mt-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-1">
            <p className="b2b-display text-sm font-extrabold text-slate-950 tracking-tight">
              Streaming Argy
            </p>
            <p className="text-xs text-slate-500">
              Auditoría de pauta publicitaria y verificación de audiencia en streaming de YouTube · Horario Argentina (GMT-3).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs font-medium text-slate-600">
            <a
              href="/home2"
              onClick={(e) => handleLink(e, '/home2')}
              className="hover:text-slate-950 transition-colors"
            >
              Inicio (B2B)
            </a>
            <a
              href="/medicion2"
              onClick={(e) => handleLink(e, '/medicion2')}
              className="hover:text-slate-950 transition-colors"
            >
              Medición de ejemplo
            </a>
            <a
              href="/ranking"
              onClick={(e) => handleLink(e, '/ranking')}
              className="hover:text-slate-950 transition-colors"
            >
              Ranking en vivo
            </a>
            <a
              href="/channels"
              onClick={(e) => handleLink(e, '/channels')}
              className="hover:text-slate-950 transition-colors"
            >
              Directorio de canales
            </a>
            <a
              href="/contacto"
              onClick={(e) => handleLink(e, '/contacto')}
              className="hover:text-slate-950 transition-colors"
            >
              Contacto
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
};

interface ChannelAvatarProps {
  src?: string;
  name: string;
  size?: 'sm' | 'md' | 'lg';
}

export const ChannelAvatar: React.FC<ChannelAvatarProps> = ({ src, name, size = 'md' }) => {
  const [failed, setFailed] = useState(false);
  const sizeClass =
    size === 'sm'
      ? 'w-8 h-8 text-xs'
      : size === 'lg'
      ? 'w-12 h-12 text-sm'
      : 'w-10 h-10 text-xs';

  const initials = (name || 'SA')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');

  if (!src || failed) {
    return (
      <div
        aria-hidden="true"
        className={`${sizeClass} rounded-full bg-slate-900 text-white font-semibold flex items-center justify-center shrink-0 select-none`}
      >
        {initials || 'SA'}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={name}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${sizeClass} rounded-full object-cover border border-slate-200 bg-slate-100 shrink-0`}
    />
  );
};
