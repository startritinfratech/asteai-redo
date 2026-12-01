'use client';

import { useRef, useState } from 'react';
import useSWR from 'swr';
import { Button, Empty, PageHeader, Panel } from '@/components/ui';
import { adminApi } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

const W = 1080;

/** Draws the welcome poster for an approved expert on a canvas (deeptech admin image generation). */
async function drawPoster(expert: any): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = W;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, W, W);
  g.addColorStop(0, '#10163a');
  g.addColorStop(1, '#2f6fe8');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, W);

  ctx.fillStyle = '#ffffff';
  ctx.font = '600 40px system-ui, sans-serif';
  ctx.fillText('AsteAI', 72, 120);
  ctx.font = '500 34px system-ui, sans-serif';
  ctx.globalAlpha = 0.8;
  ctx.fillText('Welcome to our verified expert network', 72, 180);
  ctx.globalAlpha = 1;

  if (expert.avatar_url) {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.crossOrigin = 'anonymous';
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = expert.avatar_url;
      });
      ctx.save();
      ctx.beginPath();
      ctx.arc(W / 2, 470, 190, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(img, W / 2 - 190, 280, 380, 380);
      ctx.restore();
    } catch { /* a photo we cannot load is left out */ }
  }

  ctx.textAlign = 'center';
  ctx.font = '800 76px system-ui, sans-serif';
  ctx.fillText([expert.first_name, expert.last_name].filter(Boolean).join(' '), W / 2, 770, W - 144);
  ctx.font = '500 38px system-ui, sans-serif';
  ctx.globalAlpha = 0.9;
  ctx.fillText(String(expert.headline ?? '').slice(0, 60), W / 2, 840, W - 144);
  ctx.font = '400 30px system-ui, sans-serif';
  ctx.fillText((expert.skills ?? []).slice(0, 5).join(' · '), W / 2, 910, W - 144);
  ctx.globalAlpha = 0.7;
  ctx.fillText('asteai.com', W / 2, 1010);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not draw'))), 'image/png'));
}

export default function AdminPostersPage() {
  const { data, error } = useSWR('/admin/image-generation/experts', adminApi.posterExperts);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const last = useRef<string | null>(null);

  const make = async (e: any, download: boolean) => {
    setBusy(e.id);
    try {
      const blob = await drawPoster(e);
      const url = URL.createObjectURL(blob);
      if (last.current) URL.revokeObjectURL(last.current);
      last.current = url;
      if (download) {
        const a = document.createElement('a');
        a.href = url;
        a.download = `welcome-${e.first_name}-${e.last_name}.png`.toLowerCase().replace(/\s+/g, '-');
        a.click();
      } else setPreview(url);
    } finally { setBusy(null); }
  };

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Growth & Marketing" title="Welcome Posters" sub="A square welcome image for each approved expert, for social posts." />
      {error && <Empty message={error.message} />}
      {/* A local blob: URL, which next/image cannot optimise. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {preview && <Panel><img src={preview} alt="Poster preview" style={{ width: 360, height: 360, borderRadius: 12 }} /></Panel>}
      <div className={styles.list}>
        {data?.map((e) => (
          <div key={e.id} className={styles.item}>
            <div>
              <div className={styles.itemTitle}>{e.first_name} {e.last_name}</div>
              <div className={`${styles.small} ${styles.dim}`}>{e.headline}</div>
            </div>
            <div className={styles.row}>
              <Button variant="sm" disabled={busy !== null} onClick={() => make(e, false)}>Preview</Button>
              <Button variant={['primary', 'sm']} disabled={busy !== null} onClick={() => make(e, true)}>{busy === e.id ? 'Drawing…' : 'Download PNG'}</Button>
            </div>
          </div>
        ))}
      </div>
      {data?.length === 0 && <Empty message="No approved experts yet." />}
    </div>
  );
}
