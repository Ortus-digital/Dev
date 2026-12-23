const nextConfig = require('eslint-config-next');

const relaxedNextConfig = nextConfig.map((config) => {
  if (!config.plugins?.['react-hooks']) return config;

  return {
    ...config,
    rules: {
      ...config.rules,
      'react-hooks/immutability': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/set-state-in-effect': 'off',
      // O projeto guarda "o último valor" em ref durante a pintura (título de popup que fecha,
      // cache da primeira pintura). É de propósito: fica como aviso, não como erro.
      'react-hooks/refs': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      'react/no-unescaped-entities': 'warn',
    },
  };
});

module.exports = [
  {
    ignores: [
    '.next/**',
    'node_modules/**',
    'out/**',
    'next-env.d.ts',
    // Artefatos estáticos (modelo 3D da arcada, ícones) — não são código do app.
    'public/**',
    'scripts/**',
    // Declaração de tipos de módulo CommonJS: o analisador do ESLint não lê .d.cts.
    '**/*.d.cts',
  ],
  },
  ...relaxedNextConfig,
];
