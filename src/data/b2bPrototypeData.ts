export interface StaticHeroAd {
  id: string;
  brand: string;
  category: string;
  ad_type: 'PNT' | 'Auspicio' | 'Spot / Tanda' | 'Banner / Zócalo' | 'Mención / Chivo';
  start_sec: number;
  end_sec: number;
  duration_sec: number;
  clock_time_label: string;
  viewers: number;
  excerpt: string;
}

export interface StaticHeroSample {
  id: string;
  stream_key: string;
  video_id: string;
  channel: string;
  channel_name: string;
  thumb: string;
  broadcast_date_label: string;
  video_title: string;
  total_ads: number;
  total_ad_seconds: number;
  avg_viewers: number;
  ads: StaticHeroAd[];
}

export interface StaticAuditedEmission {
  stream_key: string;
  video_id: string;
  channel: string;
  channel_name: string;
  thumb: string;
  video_title: string;
  broadcast_date_label: string;
  broadcast_sort_ts: number;
  total_ads: number;
  total_ad_seconds: number;
  unique_brands_count: number;
  brands_preview: string[];
  avg_viewers: number;
  peak_viewers: number;
  has_state_ad: boolean;
  is_eternal: boolean;
}

export interface StaticMeasuredAd extends StaticHeroAd {
  confidence: number;
}

export interface StaticMedicionData {
  stream_key: string;
  video_id: string;
  channel: string;
  channel_name: string;
  thumb: string;
  video_title: string;
  broadcast_date_label: string;
  duration_label: string;
  is_eternal: boolean;
  calibration_note: string;
  stats: {
    total_ads: number;
    unique_brands: number;
    total_ad_seconds: number;
    avg_viewers: number;
    avg_ad_viewers: number;
    peak_viewers: number;
    likes: number;
    comments_count: number;
    unique_commentators: number;
    superchats_total: number;
    superchats_count: number;
  };
  ads: StaticMeasuredAd[];
  timeline: {
    labels: string[];
    viewers: number[];
    likes: number[];
    comments: number[];
  };
}

export const HOME2_SUMMARY = {
  audited_emissions: 148,
  total_ads: 1426,
  unique_brands: 312,
  avg_viewers_per_ad: 48320,
  monitored_channels: 28,
  period_label: 'Últimos 30 días · YouTube Argentina',
};

export const HOME2_HERO_SAMPLES: StaticHeroSample[] = [
  {
    id: 'luzu-ndn',
    stream_key: 'x9l8fuSC7B4--a4b5f98843',
    video_id: 'ugpfAtNer3I',
    channel: '@luzutv',
    channel_name: 'LUZU TV',
    thumb:
      'https://yt3.ggpht.com/1-K9ikW6iP0nnfCVhcCnH2MpGSWVUee1DUL4Y8-8i_xwa-JKAv-9GEs1OKAl8ddpXMaFxOyB=s240-c-k-c0x00ffffff-no-rj',
    broadcast_date_label: '09/12/2026 · 10:26 hs',
    video_title:
      'NADIE DICE NADA: Nico Occhiato, Momi Giardina, Santi Talledo, Marcos Giles y Julia Ferreira',
    total_ads: 12,
    total_ad_seconds: 426,
    avg_viewers: 187664,
    ads: [
      {
        id: 'ad-luzu-1',
        brand: 'Sagrada Madre',
        category: 'Hogar y Bienestar',
        ad_type: 'PNT',
        start_sec: 1029,
        end_sec: 1069,
        duration_sec: 40,
        clock_time_label: '10:43',
        viewers: 168088,
        excerpt:
          'Hay momentos del día que podemos aprovechar para conectar con nosotros mismos. Para eso está Sagrada Madre con sus sahumerios e inciensos naturales.',
      },
      {
        id: 'ad-luzu-2',
        brand: "L'Oréal París",
        category: 'Cuidado Personal',
        ad_type: 'PNT',
        start_sec: 3271,
        end_sec: 3309,
        duration_sec: 38,
        clock_time_label: '11:20',
        viewers: 203079,
        excerpt:
          "Si todavía no encontraron un protector solar ideal, tienen que probar el UV Defender Aquafusion de L'Oréal París, FPS 50+ con textura ultra ligera.",
      },
      {
        id: 'ad-luzu-3',
        brand: 'IOL Inversiones',
        category: 'Fintech / Bancos',
        ad_type: 'PNT',
        start_sec: 3309,
        end_sec: 3328,
        duration_sec: 19,
        clock_time_label: '11:21',
        viewers: 203320,
        excerpt:
          'No dejes tu plata quieta y hacé que crezca con el broker con 25 años de trayectoria. Con IOL invertir es poder.',
      },
    ],
  },
  {
    id: 'olga-sqv',
    stream_key: 'qlMsC4TNmKo',
    video_id: 'qlMsC4TNmKo',
    channel: '@olgaenvivo_',
    channel_name: 'OLGA',
    thumb:
      'https://yt3.ggpht.com/D4kn5IQBl9r2r-B03hGiUKXtO1xq59lh5F1ARe5UnngDI3TH3LIW6liz2nidzy8NAhKW-wucig=s240-c-k-c0x00ffffff-no-rj',
    broadcast_date_label: '09/12/2026 · 10:15 hs',
    video_title:
      'SOÑÉ QUE VOLABA con Migue Granados, Lucas Fridman, Vicky Garabal y Homero Pettinato',
    total_ads: 13,
    total_ad_seconds: 394,
    avg_viewers: 84210,
    ads: [
      {
        id: 'ad-olga-1',
        brand: 'Amerian Hoteles',
        category: 'Turismo',
        ad_type: 'PNT',
        start_sec: 2631,
        end_sec: 2669,
        duration_sec: 38,
        clock_time_label: '11:01',
        viewers: 81815,
        excerpt:
          'Descuentos en Amerian Hoteles para conocer la Argentina con hoteles en destinos de todo el país.',
      },
      {
        id: 'ad-olga-2',
        brand: 'IOL Inversiones',
        category: 'Fintech / Bancos',
        ad_type: 'Auspicio',
        start_sec: 2708,
        end_sec: 2726,
        duration_sec: 18,
        clock_time_label: '11:02',
        viewers: 83948,
        excerpt: 'La siguiente columna con Andy Canepa es auspiciada por IOL Inversiones.',
      },
      {
        id: 'ad-olga-3',
        brand: 'Pato Purific',
        category: 'Consumo Masivo',
        ad_type: 'PNT',
        start_sec: 4450,
        end_sec: 4488,
        duration_sec: 38,
        clock_time_label: '11:31',
        viewers: 91649,
        excerpt:
          'Pato Purific presenta su nuevo Spray & Block para el hogar, ya disponible en supermercados.',
      },
    ],
  },
  {
    id: 'azz-npp',
    stream_key: 'oT0m_vIINlU',
    video_id: 'oT0m_vIINlU',
    channel: '@somosazz',
    channel_name: 'AZZ',
    thumb:
      'https://yt3.ggpht.com/ISC3Kd6jDr8DOIzS_R1T5I8W_knmL9BJKbZRydIkfbqgTqiQOnrrg7xC60qulkVZH7qdej7E=s240-c-k-c0x00ffffff-no-rj',
    broadcast_date_label: '08/12/2026 · 22:00 hs',
    video_title:
      'NO PODEMOS PERDER con Flavio Azzaro y Cristian Malaspina, Presidente de Argentinos Juniors',
    total_ads: 10,
    total_ad_seconds: 312,
    avg_viewers: 24291,
    ads: [
      {
        id: 'ad-azz-1',
        brand: 'Bagunza',
        category: 'Indumentaria',
        ad_type: 'PNT',
        start_sec: 8983,
        end_sec: 9040,
        duration_sec: 57,
        clock_time_label: '00:30',
        viewers: 26153,
        excerpt:
          'Hasta 50% de descuento en Bagunza en líneas de clubes y Selección Argentina escaneando el QR en pantalla.',
      },
      {
        id: 'ad-azz-2',
        brand: 'Cetrogar',
        category: 'Retail',
        ad_type: 'PNT',
        start_sec: 9040,
        end_sec: 9058,
        duration_sec: 18,
        clock_time_label: '00:31',
        viewers: 26044,
        excerpt:
          'En Cetrogar hasta 18 cuotas sin interés en regalos anticipados usando el código AZ10.',
      },
      {
        id: 'ad-azz-3',
        brand: 'Telecentro',
        category: 'Telecomunicaciones',
        ad_type: 'PNT',
        start_sec: 9078,
        end_sec: 9097,
        duration_sec: 19,
        clock_time_label: '00:32',
        viewers: 25971,
        excerpt:
          'Transformá tu hogar con Telecentro: Deco 4K con Android TV más 700 megas Wi-Fi 6.',
      },
    ],
  },
  {
    id: 'infobae-dm',
    stream_key: 'eL4c0D44TME',
    video_id: 'eL4c0D44TME',
    channel: '@Infobae',
    channel_name: 'Infobae',
    thumb:
      'https://yt3.ggpht.com/BvlDAbXA9gtllpd9IB1mmCRh9nd5ftrFnWGjcTDmm_M3rXCMXqGG5nHSqNxgFCaQcLt7vjDNAk4=s240-c-k-c0x00ffffff-no-rj',
    broadcast_date_label: '08/12/2026 · 20:55 hs',
    video_title:
      'DALE MATCH con Marcelo Tinelli, La Castro, Anita Martínez, Carito Müller y Bauleti',
    total_ads: 17,
    total_ad_seconds: 485,
    avg_viewers: 32299,
    ads: [
      {
        id: 'ad-inf-1',
        brand: 'Deloitte',
        category: 'Servicios Profesionales',
        ad_type: 'PNT',
        start_sec: 1840,
        end_sec: 1859,
        duration_sec: 19,
        clock_time_label: '21:25',
        viewers: 31240,
        excerpt:
          'Deloitte, firma líder de servicios profesionales con más de 115 años en el país.',
      },
      {
        id: 'ad-inf-2',
        brand: 'Multitravel.com',
        category: 'Turismo',
        ad_type: 'Spot / Tanda',
        start_sec: 2421,
        end_sec: 2440,
        duration_sec: 19,
        clock_time_label: '21:35',
        viewers: 33525,
        excerpt:
          'Paquetes a Brasil y el Caribe en Multitravel.com. Reservá tus próximas vacaciones online.',
      },
      {
        id: 'ad-inf-3',
        brand: 'OSDE',
        category: 'Salud',
        ad_type: 'PNT',
        start_sec: 3110,
        end_sec: 3132,
        duration_sec: 22,
        clock_time_label: '21:47',
        viewers: 34890,
        excerpt:
          'Llegó Flux, el nuevo plan joven de OSDE pensado para que no dejes de hacer planes.',
      },
    ],
  },
];

export const HOME2_AUDITED_EMISSIONS: StaticAuditedEmission[] = [
  {
    stream_key: 'x9l8fuSC7B4--a4b5f98843',
    video_id: 'ugpfAtNer3I',
    channel: '@luzutv',
    channel_name: 'LUZU TV',
    thumb:
      'https://yt3.ggpht.com/1-K9ikW6iP0nnfCVhcCnH2MpGSWVUee1DUL4Y8-8i_xwa-JKAv-9GEs1OKAl8ddpXMaFxOyB=s240-c-k-c0x00ffffff-no-rj',
    video_title:
      'NADIE DICE NADA: Nico Occhiato, Momi Giardina, Santi Talledo, Marcos Giles y Julia Ferreira',
    broadcast_date_label: '09/12/2026 10:26 hs',
    broadcast_sort_ts: 1796822760,
    total_ads: 12,
    total_ad_seconds: 426,
    unique_brands_count: 9,
    brands_preview: [
      'IOL Inversiones',
      "L'Oréal París",
      'Mercado Pago',
      'PedidosYa',
      'Sagrada Madre',
      'Samsung',
      'Quilmes',
      'Personal Flow',
      'Chevrolet',
    ],
    avg_viewers: 187664,
    peak_viewers: 214850,
    has_state_ad: false,
    is_eternal: false,
  },
  {
    stream_key: 'qlMsC4TNmKo',
    video_id: 'qlMsC4TNmKo',
    channel: '@olgaenvivo_',
    channel_name: 'OLGA',
    thumb:
      'https://yt3.ggpht.com/D4kn5IQBl9r2r-B03hGiUKXtO1xq59lh5F1ARe5UnngDI3TH3LIW6liz2nidzy8NAhKW-wucig=s240-c-k-c0x00ffffff-no-rj',
    video_title:
      'SOÑÉ QUE VOLABA con Migue Granados, Lucas Fridman, Vicky Garabal y Homero Pettinato',
    broadcast_date_label: '09/12/2026 10:15 hs',
    broadcast_sort_ts: 1796822100,
    total_ads: 13,
    total_ad_seconds: 394,
    unique_brands_count: 10,
    brands_preview: [
      'Amerian Hoteles',
      'IOL Inversiones',
      'Pato Purific',
      'PedidosYa',
      'Cerveza Patagonia',
      'Banco Galicia',
    ],
    avg_viewers: 84210,
    peak_viewers: 96400,
    has_state_ad: false,
    is_eternal: false,
  },
  {
    stream_key: 'eL4c0D44TME',
    video_id: 'eL4c0D44TME',
    channel: '@Infobae',
    channel_name: 'Infobae',
    thumb:
      'https://yt3.ggpht.com/BvlDAbXA9gtllpd9IB1mmCRh9nd5ftrFnWGjcTDmm_M3rXCMXqGG5nHSqNxgFCaQcLt7vjDNAk4=s240-c-k-c0x00ffffff-no-rj',
    video_title:
      'DALE MATCH con Marcelo Tinelli, La Castro, Anita Martínez, Carito Müller y Bauleti',
    broadcast_date_label: '08/12/2026 20:55 hs',
    broadcast_sort_ts: 1796774100,
    total_ads: 17,
    total_ad_seconds: 485,
    unique_brands_count: 12,
    brands_preview: [
      'OSDE',
      'Multitravel.com',
      'Deloitte',
      'Dermaglos',
      'GCBA',
      'Kilómetro 1 Viajes',
    ],
    avg_viewers: 32299,
    peak_viewers: 38910,
    has_state_ad: true,
    is_eternal: false,
  },
  {
    stream_key: 'oT0m_vIINlU',
    video_id: 'oT0m_vIINlU',
    channel: '@somosazz',
    channel_name: 'AZZ',
    thumb:
      'https://yt3.ggpht.com/ISC3Kd6jDr8DOIzS_R1T5I8W_knmL9BJKbZRydIkfbqgTqiQOnrrg7xC60qulkVZH7qdej7E=s240-c-k-c0x00ffffff-no-rj',
    video_title:
      'NO PODEMOS PERDER con Flavio Azzaro y Cristian Malaspina, Presidente de Argentinos Juniors',
    broadcast_date_label: '08/12/2026 22:00 hs',
    broadcast_sort_ts: 1796778000,
    total_ads: 10,
    total_ad_seconds: 312,
    unique_brands_count: 7,
    brands_preview: ['Bagunza', 'Cetrogar', 'Telecentro', 'Betsson', 'Quilmes'],
    avg_viewers: 24291,
    peak_viewers: 28140,
    has_state_ad: false,
    is_eternal: false,
  },
  {
    stream_key: 'aYj7WkGAJpU--c9a4702959',
    video_id: 'aYj7WkGAJpU',
    channel: '@Bondi_liveok',
    channel_name: 'Bondi Live',
    thumb:
      'https://yt3.ggpht.com/lcFQGgvv2BJjvPdPh997RzbkCVkQyWvm49dP95bfzh9cAKFmeVgCGvu_q9NFPl12upBMm9qcKmc=s240-c-k-c0x00ffffff-no-rj',
    video_title: 'LA LINTERNA con Laura Ubfal, Flor Cabrera y Agus Rey',
    broadcast_date_label: '08/12/2026 14:00 hs',
    broadcast_sort_ts: 1796749200,
    total_ads: 8,
    total_ad_seconds: 215,
    unique_brands_count: 6,
    brands_preview: ['Naranja X', 'Dermaglos', 'Marce Moraf', 'La Marena Pastificio'],
    avg_viewers: 23842,
    peak_viewers: 29574,
    has_state_ad: false,
    is_eternal: true,
  },
  {
    stream_key: 'dCDDKmOLP8U',
    video_id: 'dCDDKmOLP8U',
    channel: '@carajostream',
    channel_name: 'Carajo',
    thumb:
      'https://yt3.ggpht.com/GjtA4xpFcGiFO77iLqqz2wGEBdqJ3fC6BVy4hW3bPYSq0EUhrVQJti1QIpdAcDmPyeMxvFPfIQ=s240-c-k-c0x00ffffff-no-rj',
    video_title: 'LA MISA con El Gordo Dan — Análisis político y actualidad',
    broadcast_date_label: '07/12/2026 21:00 hs',
    broadcast_sort_ts: 1796688000,
    total_ads: 6,
    total_ad_seconds: 224,
    unique_brands_count: 5,
    brands_preview: ['NF Nutrition', 'Gordos Gaming', 'Seiri Argentina', 'IOL Inversiones'],
    avg_viewers: 15687,
    peak_viewers: 19420,
    has_state_ad: false,
    is_eternal: false,
  },
  {
    stream_key: '9_UhnUW6IBI',
    video_id: '9_UhnUW6IBI',
    channel: '@somoslacasa',
    channel_name: 'LA CASA STREAMING',
    thumb:
      'https://yt3.ggpht.com/A6Z42adUjC5VGszImuvuTYyAeAy4S7WuW64ZnPMl8FhVT_QDViEGo11EtP_BiYszAFcq0pih0wQ=s240-c-k-c0x00ffffff-no-rj',
    video_title: 'TARDE DE ROSCA con Robertito, Nico y Mumi',
    broadcast_date_label: '07/12/2026 17:00 hs',
    broadcast_sort_ts: 1796673600,
    total_ads: 6,
    total_ad_seconds: 268,
    unique_brands_count: 5,
    brands_preview: ['Puma Energy', 'Mar del Plata', 'Costa 70', 'PedidosYa'],
    avg_viewers: 9635,
    peak_viewers: 12180,
    has_state_ad: true,
    is_eternal: false,
  },
  {
    stream_key: 'piiEVh9Vkfs--578e399649',
    video_id: 'piiEVh9Vkfs',
    channel: '@ElObservador107.9',
    channel_name: 'El Observador 107.9',
    thumb:
      'https://yt3.ggpht.com/MmlOtGwNdzp-2FlnS4Zk8aCd1JCVlzPo-57bkvRkoywzGmxXaLWSazItM8dkVa7TEAAGkgOQug=s240-c-k-c0x00ffffff-no-rj',
    video_title: '#YANINA1079 por EL OBSERVADOR 107.9 con Yanina Latorre',
    broadcast_date_label: '07/12/2026 16:00 hs',
    broadcast_sort_ts: 1796670000,
    total_ads: 35,
    total_ad_seconds: 742,
    unique_brands_count: 19,
    brands_preview: ['Naranja X', 'Credelio', 'Toro Montevideo', 'OSDE', 'Banco Nación'],
    avg_viewers: 8975,
    peak_viewers: 11250,
    has_state_ad: true,
    is_eternal: true,
  },
];

export const MEDICION2_STATIC_DATA: StaticMedicionData = {
  stream_key: 'x9l8fuSC7B4--a4b5f98843',
  video_id: 'ugpfAtNer3I',
  channel: '@luzutv',
  channel_name: 'LUZU TV',
  thumb:
    'https://yt3.ggpht.com/1-K9ikW6iP0nnfCVhcCnH2MpGSWVUee1DUL4Y8-8i_xwa-JKAv-9GEs1OKAl8ddpXMaFxOyB=s240-c-k-c0x00ffffff-no-rj',
  video_title:
    'NADIE DICE NADA: NICO OCCHIATO, MOMI GIARDINA, SANTI TALLEDO, MARCOS GILES Y JULIA FERREIRA | EN VIVO',
  broadcast_date_label: '09/12/2026 10:26 hs',
  duration_label: '2h 14m',
  is_eternal: false,
  calibration_note: 'Timestamps sincronizados con audiencia concurrente YouTube (GMT-3)',
  stats: {
    total_ads: 12,
    unique_brands: 9,
    total_ad_seconds: 426,
    avg_viewers: 187664,
    avg_ad_viewers: 194120,
    peak_viewers: 214850,
    likes: 48920,
    comments_count: 64310,
    unique_commentators: 18420,
    superchats_total: 412500,
    superchats_count: 38,
  },
  ads: [
    {
      id: 'ad-m2-01',
      brand: 'Personal Flow',
      category: 'Telecomunicaciones',
      ad_type: 'Auspicio',
      start_sec: 410,
      end_sec: 434,
      duration_sec: 24,
      clock_time_label: '10:32:50',
      viewers: 141230,
      confidence: 0.97,
      excerpt:
        'Arrancamos Nadie Dice Nada conectados con la fibra de Personal Flow. Todo el contenido en vivo y on demand desde cualquier pantalla.',
    },
    {
      id: 'ad-m2-02',
      brand: 'Sagrada Madre',
      category: 'Hogar y Bienestar',
      ad_type: 'PNT',
      start_sec: 1029,
      end_sec: 1069,
      duration_sec: 40,
      clock_time_label: '10:43:10',
      viewers: 168088,
      confidence: 0.99,
      excerpt:
        'Che, hay momentos del día que podemos aprovechar para conectar con nosotros mismos... Para eso está Sagrada Madre con sus sahumerios e inciensos naturales. @sagradamadre.oficial',
    },
    {
      id: 'ad-m2-03',
      brand: 'Mercado Pago',
      category: 'Fintech / Bancos',
      ad_type: 'PNT',
      start_sec: 1745,
      end_sec: 1791,
      duration_sec: 46,
      clock_time_label: '10:55:05',
      viewers: 182450,
      confidence: 0.98,
      excerpt:
        'Con tu cuenta remunerada en Mercado Pago tu plata rinde todos los días sin hacer nada y la tenés disponible las 24 horas para pagar con QR.',
    },
    {
      id: 'ad-m2-04',
      brand: 'PedidosYa',
      category: 'Delivery / Apps',
      ad_type: 'Banner / Zócalo',
      start_sec: 2210,
      end_sec: 2235,
      duration_sec: 25,
      clock_time_label: '11:02:50',
      viewers: 191840,
      confidence: 0.94,
      excerpt:
        'Zócalo en pantalla + mención de mesa: pedí el almuerzo por PedidosYa Market y usá el código NDN20 para envío bonificado.',
    },
    {
      id: 'ad-m2-05',
      brand: 'Samsung',
      category: 'Tecnología',
      ad_type: 'PNT',
      start_sec: 2780,
      end_sec: 2828,
      duration_sec: 48,
      clock_time_label: '11:12:20',
      viewers: 199410,
      confidence: 0.98,
      excerpt:
        'Mirá la definición con la que grabamos la previa con el nuevo Galaxy S25 Ultra de Samsung. Plan Canje vigente en tiendas oficiales.',
    },
    {
      id: 'ad-m2-06',
      brand: "L'Oréal París",
      category: 'Cuidado Personal',
      ad_type: 'PNT',
      start_sec: 3271,
      end_sec: 3309,
      duration_sec: 38,
      clock_time_label: '11:20:42',
      viewers: 203079,
      confidence: 0.99,
      excerpt:
        "Si todavía no encontraron un protector solar ideal, tienen que probar el UV Defender Aquafusion de L'Oréal París, tiene FPS 50+ con una textura ultra ligera.",
    },
    {
      id: 'ad-m2-07',
      brand: 'IOL Inversiones',
      category: 'Fintech / Bancos',
      ad_type: 'PNT',
      start_sec: 3309,
      end_sec: 3328,
      duration_sec: 19,
      clock_time_label: '11:21:20',
      viewers: 203320,
      confidence: 0.99,
      excerpt:
        '¿Sabías que podés hacer que tus ahorros rindan mucho más? No dejes tu plata quieta y hacé que crezca con el broker con 25 años de trayectoria. Con IOL invertir es poder.',
    },
    {
      id: 'ad-m2-08',
      brand: 'Quilmes',
      category: 'Bebidas',
      ad_type: 'Spot / Tanda',
      start_sec: 4120,
      end_sec: 4156,
      duration_sec: 36,
      clock_time_label: '11:34:40',
      viewers: 211640,
      confidence: 0.96,
      excerpt:
        'Spot audiovisual en bloque de tanda: Quilmes 0.0%, todo el sabor de la cerveza clásica ahora sin alcohol para cualquier momento del día.',
    },
    {
      id: 'ad-m2-09',
      brand: 'Chevrolet',
      category: 'Automotriz',
      ad_type: 'PNT',
      start_sec: 4685,
      end_sec: 4737,
      duration_sec: 52,
      clock_time_label: '11:44:05',
      viewers: 214120,
      confidence: 0.98,
      excerpt:
        'La nueva Chevrolet Tracker ya está en concesionarios con Wi-Fi nativo a bordo y financiación tasa 0% en 18 cuotas.',
    },
    {
      id: 'ad-m2-10',
      brand: 'Mercado Pago',
      category: 'Fintech / Bancos',
      ad_type: 'Auspicio',
      start_sec: 5490,
      end_sec: 5518,
      duration_sec: 28,
      clock_time_label: '11:57:30',
      viewers: 208930,
      confidence: 0.95,
      excerpt:
        'La consigna del día con mensajes de la comunidad llega presentada por Mercado Pago.',
    },
    {
      id: 'ad-m2-11',
      brand: 'IOL Inversiones',
      category: 'Fintech / Bancos',
      ad_type: 'Banner / Zócalo',
      start_sec: 6180,
      end_sec: 6206,
      duration_sec: 26,
      clock_time_label: '12:09:00',
      viewers: 204510,
      confidence: 0.93,
      excerpt:
        'Refuerzo en zócalo inferior + cierre de columna económica: abrí tu cuenta comitente 100% online sin costo de mantenimiento en IOL Inversiones.',
    },
    {
      id: 'ad-m2-12',
      brand: 'PedidosYa',
      category: 'Delivery / Apps',
      ad_type: 'PNT',
      start_sec: 7020,
      end_sec: 7064,
      duration_sec: 44,
      clock_time_label: '12:23:00',
      viewers: 197820,
      confidence: 0.97,
      excerpt:
        'Antes de cerrar el programa ya estamos pidiendo el mediodía por PedidosYa. Entrá a la app y aprovechá hasta 35% off en combos seleccionados.',
    },
  ],
  timeline: {
    labels: [
      '10:25',
      '10:30',
      '10:35',
      '10:40',
      '10:45',
      '10:50',
      '10:55',
      '11:00',
      '11:05',
      '11:10',
      '11:15',
      '11:20',
      '11:25',
      '11:30',
      '11:35',
      '11:40',
      '11:45',
      '11:50',
      '11:55',
      '12:00',
      '12:05',
      '12:10',
      '12:15',
      '12:20',
      '12:25',
      '12:30',
      '12:35',
      '12:40',
    ],
    viewers: [
      118400, 134200, 146800, 161500, 171200, 178900, 182450, 189100, 193400, 197600, 200800,
      203079, 206400, 209300, 211640, 213400, 214850, 212300, 209800, 208100, 206200, 204510,
      202100, 199500, 196900, 191200, 183500, 169400,
    ],
    likes: [
      8200, 11400, 14800, 17900, 20600, 23100, 25400, 27900, 30100, 32200, 34100, 35800, 37400,
      38900, 40300, 41600, 42800, 43900, 44800, 45600, 46200, 46800, 47300, 47800, 48200, 48500,
      48750, 48920,
    ],
    comments: [
      1420, 1890, 2150, 2410, 2680, 2590, 2740, 2910, 2830, 2760, 2690, 2980, 2850, 2720, 2610,
      2890, 3120, 2940, 2680, 2510, 2380, 2240, 2110, 1980, 1820, 1690, 1480, 1210,
    ],
  },
};

export function formatTimecode(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatDurationShort(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec || 0));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return secs > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${mins}m`;
}

export function formatIntEs(value: number): string {
  return Math.round(value || 0).toLocaleString('es-AR');
}
