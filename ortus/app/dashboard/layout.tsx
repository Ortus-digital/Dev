'use client';

import { useLayoutEffect } from 'react';
import s from './Painel.module.css';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  useLayoutEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    html.classList.add('ortus-dashboard-fixed');
    body.classList.add('ortus-dashboard-fixed', s.ativo);
    return () => {
      html.classList.remove('ortus-dashboard-fixed');
      body.classList.remove('ortus-dashboard-fixed', s.ativo);
    };
  }, []);

  return <>{children}</>;
}
