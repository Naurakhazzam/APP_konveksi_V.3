'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import {
  ChevronLeft, ChevronRight, ChevronDown, Loader2, X, Users, Shirt, Wallet, AlertCircle, Scissors, Download,
  CheckSquare, Trash2, History, CalendarCheck, UtensilsCrossed,
} from 'lucide-react';
import {
  getOverviewPekerja,
  getDetailPekerja,
  lunaskanUpahPekerja,
  lunaskanEntriUpah,
  hapusEntriUpah,
  getOverviewPekerjaExportCSV,
  getExportKantorCSV,
  getRiwayatPelunasan,
  getDetailRiwayatPekerja,
  getUangMakanJahit,
  getUangMakanPerPekerja,
  lunaskanUangMakan,
  type UangMakanPeriode,
  type RingkasanPekerja,
  type DetailPekerjaan,
  type RingkasanRiwayat,
} from '@/lib/actions/penggajian/overview-pekerja.actions';

const rupiah = (n: number) => 'Rp' + n.toLocaleString('id-ID');

/** Baris yang id-nya uuid asli gaji_ledger — cuma ini yang bisa dilunaskan
 *  atau dihapus satu-satu. Baris "sedang dikerjakan" belum punya entri
 *  ledger (id-nya gabungan bundle_id-tahap), jadi tidak eligible. */
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bisaDipilih = (r: DetailPekerjaan) => r.keadaan === 'belum_dibayar' && UUID_REGEX.test(r.id);

const TAHAP_LABEL: Record<string, string> = {
  cutting: 'Cutting',
  jahit: 'Jahit',
  lubang_kancing: 'Lubang Kancing',
  buang_benang: 'Buang Benang',
  qc: 'QC',
  steam: 'Steam',
  packing: 'Packing',
};

const TAHAP_URUTAN = ['cutting', 'jahit', 'lubang_kancing', 'buang_benang', 'qc', 'steam', 'packing'];

const tanggalPanjang = (iso: string) =>
  new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });

const tanggalPendek = (iso: string) =>
  new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });

/** Geser rentang mingguan sebanyak n minggu (boleh negatif). */
function geserMinggu(dari: string, sampai: string, n: number) {
  const geser = (s: string) => {
    const d = new Date(s + 'T00:00:00');
    d.setDate(d.getDate() + n * 7);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  return { dari: geser(dari), sampai: geser(sampai) };
}

export default function OverviewPekerjaClient({
  initialData, initialUangMakan, initialMakanPerOrang, dari: dariAwal, sampai: sampaiAwal,
}: {
  initialData: RingkasanPekerja[];
  initialUangMakan: UangMakanPeriode;
  initialMakanPerOrang: Record<string, number>;
  dari: string;
  sampai: string;
}) {
  const [periode, setPeriode] = useState({ dari: dariAwal, sampai: sampaiAwal });
  const [data, setData] = useState<RingkasanPekerja[]>(initialData);
  const [uangMakan, setUangMakan] = useState<UangMakanPeriode>(initialUangMakan);
  // Uang makan per penjahit — hanya ditambahkan ke angka TAMPILAN Perlu Dibayar,
  // tidak ikut pelunasan (gaji_ledger tetap upah saja).
  const [makanPerOrang, setMakanPerOrang] = useState<Record<string, number>>(initialMakanPerOrang);
  const [isLoading, setIsLoading] = useState(false);
  const [terpilih, setTerpilih] = useState<RingkasanPekerja | null>(null);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportKantorLoading, setExportKantorLoading] = useState(false);

  const [tab, setTab] = useState<'terbuka' | 'riwayat'>('terbuka');
  const [riwayat, setRiwayat] = useState<RingkasanRiwayat[]>([]);
  const [riwayatLoading, setRiwayatLoading] = useState(false);
  const [riwayatTerpilih, setRiwayatTerpilih] = useState<RingkasanRiwayat | null>(null);
  const [riwayatDimuat, setRiwayatDimuat] = useState(false);

  const mingguIni = periode.dari === dariAwal;

  const unduhCsv = (csv: string, namaFile: string) => {
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = namaFile;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a); URL.revokeObjectURL(url);
  };

  const handleExport = async () => {
    setExportLoading(true);
    try {
      const csv = await getOverviewPekerjaExportCSV(periode.dari, periode.sampai);
      unduhCsv(csv, `overview-pekerja-${periode.dari}_${periode.sampai}.csv`);
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal export data');
    } finally {
      setExportLoading(false);
    }
  };

  const handleExportKantor = async () => {
    setExportKantorLoading(true);
    try {
      const csv = await getExportKantorCSV(periode.dari, periode.sampai);
      unduhCsv(csv, `export-kantor-${periode.dari}_${periode.sampai}.csv`);
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal export data');
    } finally {
      setExportKantorLoading(false);
    }
  };

  const muat = useCallback(async (p: { dari: string; sampai: string }) => {
    setIsLoading(true);
    try {
      const [ringkasan, makan, perOrang] = await Promise.all([
        getOverviewPekerja(p.dari, p.sampai),
        getUangMakanJahit(p.dari, p.sampai),
        getUangMakanPerPekerja(p.dari, p.sampai),
      ]);
      setData(ringkasan);
      setUangMakan(makan);
      setMakanPerOrang(perOrang);
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal memuat data');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const muatRiwayat = useCallback(async (p: { dari: string; sampai: string }) => {
    setRiwayatLoading(true);
    try {
      setRiwayat(await getRiwayatPelunasan(p.dari, p.sampai));
      setRiwayatDimuat(true);
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal memuat riwayat pelunasan');
    } finally {
      setRiwayatLoading(false);
    }
  }, []);

  const pindah = (n: number) => {
    const p = geserMinggu(periode.dari, periode.sampai, n);
    setPeriode(p);
    if (tab === 'riwayat') muatRiwayat(p); else muat(p);
  };

  const gantiTab = (t: 'terbuka' | 'riwayat') => {
    setTab(t);
    if (t === 'riwayat' && !riwayatDimuat) muatRiwayat(periode);
  };

  const total = useMemo(() => ({
    pekerja: data.length,
    perTahap: gabungPerTahap(data),
    upah: data.reduce((s, d) => s + d.total_upah, 0),
    belumLunas: data.reduce((s, d) => s + d.upah_belum_lunas, 0),
    sedangDikerjakan: data.reduce((s, d) => s + d.jml_sedang_dikerjakan, 0),
    makan: uangMakan.baris.reduce((s, b) => s + b.total, 0),
  }), [data, uangMakan]);

  const totalRiwayat = useMemo(() => ({
    pekerja: riwayat.length,
    perTahap: gabungPerTahap(riwayat),
    upah: riwayat.reduce((s, d) => s + d.total_upah, 0),
    entri: riwayat.reduce((s, d) => s + d.jumlah_entri, 0),
  }), [riwayat]);

  return (
    <div className="space-y-5">
      {/* Tab: perlu dibayar vs sudah lunas */}
      <div className="flex items-center gap-1 border-b border-[#2A2D31]">
        <button
          onClick={() => gantiTab('terbuka')}
          className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 -mb-px transition-colors ${
            tab === 'terbuka'
              ? 'border-[#e5c17b] text-[#e5c17b]'
              : 'border-transparent text-[#9aa0a6] hover:text-[#e8eaed]'
          }`}
        >
          <AlertCircle className="w-3.5 h-3.5" />
          Perlu Dibayar
        </button>
        <button
          onClick={() => gantiTab('riwayat')}
          className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 -mb-px transition-colors ${
            tab === 'riwayat'
              ? 'border-[#e5c17b] text-[#e5c17b]'
              : 'border-transparent text-[#9aa0a6] hover:text-[#e8eaed]'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          Riwayat Lunas
        </button>
      </div>

      {/* Navigasi minggu */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => pindah(-1)}
            disabled={tab === 'riwayat' ? riwayatLoading : isLoading}
            className="p-2 rounded-lg border border-[#2A2D31] text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2A2D31] transition-colors disabled:opacity-40"
            title="Minggu sebelumnya"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="px-3">
            <div className="text-sm font-semibold text-[#e8eaed]">
              {tanggalPendek(periode.dari)} – {tanggalPanjang(periode.sampai)}
            </div>
            <div className="text-[10px] text-[#9aa0a6] mt-0.5">
              {tab === 'riwayat'
                ? 'Yang dibayar minggu ini'
                : (mingguIni ? 'Siklus gaji berjalan' : 'Siklus gaji')} · Sabtu – Jumat
            </div>
          </div>
          <button
            onClick={() => pindah(1)}
            disabled={(tab === 'riwayat' ? riwayatLoading : isLoading) || mingguIni}
            className="p-2 rounded-lg border border-[#2A2D31] text-[#9aa0a6] hover:text-[#e8eaed] hover:bg-[#2A2D31] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            title={mingguIni ? 'Sudah di minggu terkini' : 'Minggu berikutnya'}
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          {!mingguIni && (
            <button
              onClick={() => {
                const p = { dari: dariAwal, sampai: sampaiAwal };
                setPeriode(p);
                if (tab === 'riwayat') muatRiwayat(p); else muat(p);
              }}
              className="ml-1 text-[10px] text-[#e5c17b] underline underline-offset-2 hover:text-[#f0d194]"
            >
              Kembali ke minggu ini
            </button>
          )}
        </div>
        <div className="flex items-center gap-3">
          {(tab === 'riwayat' ? riwayatLoading : isLoading) && (
            <span className="flex items-center gap-2 text-xs text-[#9aa0a6]">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#e5c17b]" /> Memuat...
            </span>
          )}
          {tab === 'terbuka' && (
          <button
            onClick={handleExport}
            disabled={exportLoading || data.length === 0}
            className="flex items-center gap-2 h-9 px-3 rounded-lg border border-[#2A2D31] text-[#9aa0a6] text-xs font-medium hover:bg-[#2A2D31] hover:text-[#e8eaed] transition-colors disabled:opacity-40"
          >
            {exportLoading
              ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
              : <Download className="w-3.5 h-3.5" />}
            {exportLoading ? 'Mengunduh...' : 'Export CSV'}
          </button>
          )}
          {tab === 'terbuka' && (
          <button
            onClick={handleExportKantor}
            disabled={exportKantorLoading || data.length === 0}
            title="Rincian per tahap produksi, tanpa nama karyawan"
            className="flex items-center gap-2 h-9 px-3 rounded-lg border border-[#2A2D31] text-[#9aa0a6] text-xs font-medium hover:bg-[#2A2D31] hover:text-[#e8eaed] transition-colors disabled:opacity-40"
          >
            {exportKantorLoading
              ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
              : <Download className="w-3.5 h-3.5" />}
            {exportKantorLoading ? 'Mengunduh...' : 'Export Kantor'}
          </button>
          )}
        </div>
      </div>

      {tab === 'terbuka' ? (
        <>
          {/* Ringkasan periode */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <KartuTotal icon={<Users className="w-4 h-4" />} label="Pekerja" nilai={String(total.pekerja)} />
            <KartuTotal icon={<Wallet className="w-4 h-4" />} label="Sedang Dikerjakan" nilai={`${total.sedangDikerjakan}×`} />
            <KartuTotal
              icon={<AlertCircle className="w-4 h-4" />}
              label="Perlu Dibayar"
              nilai={rupiah(total.belumLunas + total.makan)}
              keterangan={total.makan > 0
                ? `Upah ${rupiah(total.belumLunas)} + uang makan ${rupiah(total.makan)}`
                : undefined}
              waspada={total.belumLunas + total.makan > 0}
            />
          </div>
          <KartuPerTahap perTahap={total.perTahap} />
          <KartuUangMakan uangMakan={uangMakan} periode={periode} onLunas={() => muat(periode)} />

          {/* Kartu per pekerja */}
          {data.length === 0 ? (
            <div className="rounded-xl border border-[#2A2D31] bg-[#1A1D1F] px-4 py-16 text-center">
              <div className="text-[#9aa0a6] text-sm">Tidak ada upah yang perlu dibayar</div>
              <p className="text-[10px] text-[#9aa0a6]/50 mt-1">
                Semua sudah lunas. Coba lihat minggu sebelumnya lewat tombol panah.
              </p>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {data.map(p => {
                const makan = makanPerOrang[p.karyawan_id] ?? 0;
                return (
                  <button
                    key={p.karyawan_id}
                    onClick={() => setTerpilih(p)}
                    className="text-left bg-[#1A1D1F] border border-[#2A2D31] rounded-xl p-4 hover:border-[#e5c17b]/50 hover:bg-[#1E2124] transition-colors group"
                  >
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div className="min-w-0">
                        <div className="font-bold text-[#e8eaed] truncate group-hover:text-[#e5c17b] transition-colors">
                          {p.nama}
                        </div>
                        <div className="text-[10px] text-[#9aa0a6] mt-0.5">{p.jabatan}</div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        {p.jml_belum_dibayar > 0 && (
                          <span className="text-[9px] font-bold uppercase tracking-wider px-2 py-1 rounded-full bg-orange-500/10 text-orange-400 border border-orange-500/20 whitespace-nowrap">
                            {p.jml_belum_dibayar} belum dibayar
                          </span>
                        )}
                        {p.jml_sedang_dikerjakan > 0 && (
                          <span className="text-[9px] font-bold uppercase tracking-wider px-2 py-1 rounded-full bg-sky-500/10 text-sky-300 border border-sky-500/20 whitespace-nowrap">
                            {p.jml_sedang_dikerjakan} sedang dikerjakan
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 mb-3">
                      <NilaiDikerjakan perTahap={p.pcs_per_tahap} />
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">Perlu Dibayar</div>
                        <div className="text-lg font-bold text-[#e5c17b]">{rupiah(p.total_upah + makan)}</div>
                        {makan > 0 && (
                          <div className="text-[10px] text-[#9aa0a6]">
                            Upah {rupiah(p.total_upah)} + makan {rupiah(makan)}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#2A2D31]">
                      <ChipTahap perTahap={p.pcs_per_tahap} daftar={p.daftar_tahap} />
                      <span className="text-[10px] text-[#9aa0a6] group-hover:text-[#e5c17b] transition-colors shrink-0">
                        {p.jumlah_pekerjaan}× · lihat rincian →
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {terpilih && (
            <ModalDetail
              pekerja={terpilih}
              periode={periode}
              onClose={() => setTerpilih(null)}
              onLunas={() => { setTerpilih(null); muat(periode); }}
              onRefreshLatar={() => muat(periode)}
            />
          )}
        </>
      ) : (
        <>
          {/* Ringkasan riwayat */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <KartuTotal icon={<Users className="w-4 h-4" />} label="Pekerja Dibayar" nilai={String(totalRiwayat.pekerja)} />
            <KartuTotal icon={<Scissors className="w-4 h-4" />} label="Jumlah Entri" nilai={`${totalRiwayat.entri}×`} />
            <KartuTotal icon={<CalendarCheck className="w-4 h-4" />} label="Sudah Dibayar" nilai={rupiah(totalRiwayat.upah)} />
          </div>
          <KartuPerTahap perTahap={totalRiwayat.perTahap} />

          {/* Kartu per pekerja — riwayat */}
          {riwayat.length === 0 ? (
            <div className="rounded-xl border border-[#2A2D31] bg-[#1A1D1F] px-4 py-16 text-center">
              <div className="text-[#9aa0a6] text-sm">Belum ada pembayaran pada minggu ini</div>
              <p className="text-[10px] text-[#9aa0a6]/50 mt-1">
                Setiap kali "Tandai Lunas" dipencet, hasilnya akan tercatat di sini.
              </p>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {riwayat.map(p => (
                <button
                  key={p.karyawan_id}
                  onClick={() => setRiwayatTerpilih(p)}
                  className="text-left bg-[#1A1D1F] border border-[#2A2D31] rounded-xl p-4 hover:border-emerald-500/50 hover:bg-[#1E2124] transition-colors group"
                >
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="min-w-0">
                      <div className="font-bold text-[#e8eaed] truncate group-hover:text-emerald-400 transition-colors">
                        {p.nama}
                      </div>
                      <div className="text-[10px] text-[#9aa0a6] mt-0.5">{p.jabatan}</div>
                    </div>
                    <span className="text-[9px] font-bold uppercase tracking-wider px-2 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 whitespace-nowrap shrink-0">
                      Lunas
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 mb-3">
                    <NilaiDikerjakan perTahap={p.pcs_per_tahap} />
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">Sudah Dibayar</div>
                      <div className="text-lg font-bold text-emerald-400">{rupiah(p.total_upah)}</div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#2A2D31]">
                    <ChipTahap perTahap={p.pcs_per_tahap} daftar={p.daftar_tahap} />
                    <span className="text-[10px] text-[#9aa0a6] group-hover:text-emerald-400 transition-colors shrink-0">
                      dibayar {tanggalPendek(p.tanggal_bayar_terakhir)} →
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}

          {riwayatTerpilih && (
            <ModalRiwayat
              pekerja={riwayatTerpilih}
              periode={periode}
              onClose={() => setRiwayatTerpilih(null)}
              onBatal={() => { setRiwayatTerpilih(null); muatRiwayat(periode); muat(periode); }}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Jumlahkan pcs per tahap dari semua pekerja — TIDAK dijumlah lintas tahap. */
function gabungPerTahap(list: { pcs_per_tahap: Record<string, number> }[]): Record<string, number> {
  const hasil: Record<string, number> = {};
  for (const p of list) {
    for (const [t, n] of Object.entries(p.pcs_per_tahap)) hasil[t] = (hasil[t] ?? 0) + n;
  }
  return hasil;
}

const urutkanTahap = (perTahap: Record<string, number>) =>
  Object.entries(perTahap)
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => {
      const ia = TAHAP_URUTAN.indexOf(a), ib = TAHAP_URUTAN.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });

/** Kartu ringkasan: pcs yang dikerjakan, dipisah per tahap. */
function KartuPerTahap({ perTahap }: { perTahap: Record<string, number> }) {
  const baris = urutkanTahap(perTahap);
  return (
    <div className="bg-[#1A1D1F] border border-[#2A2D31] rounded-xl p-4">
      <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest font-bold text-[#9aa0a6]">
        <Shirt className="w-4 h-4" />
        Dikerjakan per Tahap
      </div>
      {baris.length === 0 ? (
        <div className="text-sm text-[#9aa0a6] mt-2">Belum ada</div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 mt-3">
          {baris.map(([t, n]) => (
            <div key={t} className="min-w-0">
              <div className="text-[10px] text-[#9aa0a6] truncate">{TAHAP_LABEL[t] ?? t}</div>
              <div className="text-lg font-bold text-[#e8eaed]">
                {n.toLocaleString('id-ID')}
                <span className="text-[10px] font-normal text-[#9aa0a6] ml-1">pcs</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Angka "Dikerjakan" di kartu pekerja: pcs kalau satu tahap, jumlah tahap kalau lebih. */
function NilaiDikerjakan({ perTahap }: { perTahap: Record<string, number> }) {
  const baris = urutkanTahap(perTahap);
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">
        Dikerjakan{baris.length === 1 ? ` · ${TAHAP_LABEL[baris[0][0]] ?? baris[0][0]}` : ''}
      </div>
      <div className="text-lg font-bold text-[#e8eaed]">
        {baris.length === 1 ? (
          <>
            {baris[0][1].toLocaleString('id-ID')}
            <span className="text-[10px] font-normal text-[#9aa0a6] ml-1">pcs</span>
          </>
        ) : baris.length === 0 ? '-' : (
          <>
            {baris.length}
            <span className="text-[10px] font-normal text-[#9aa0a6] ml-1">tahap</span>
          </>
        )}
      </div>
    </div>
  );
}

/** Label tahap di kartu pekerja, lengkap dengan pcs-nya masing-masing. */
function ChipTahap({ perTahap, daftar }: { perTahap: Record<string, number>; daftar: string[] }) {
  const baris = urutkanTahap(perTahap);
  const tanpaPcs = daftar.filter(t => !(perTahap[t] > 0));
  return (
    <div className="flex flex-wrap gap-1">
      {baris.map(([t, n]) => (
        <span key={t} className="text-[9px] text-[#9aa0a6] bg-[#2A2D31]/60 px-1.5 py-0.5 rounded whitespace-nowrap">
          {TAHAP_LABEL[t] ?? t} <b className="text-[#e8eaed]">{n.toLocaleString('id-ID')}</b>
        </span>
      ))}
      {tanpaPcs.map(t => (
        <span key={t} className="text-[9px] text-[#9aa0a6] bg-[#2A2D31]/60 px-1.5 py-0.5 rounded">
          {TAHAP_LABEL[t] ?? t}
        </span>
      ))}
    </div>
  );
}

/**
 * Tabel uang makan jahit: total pcs selesai jahit per kategori × tarif Makan HPP.
 * Tombol lunaskan → satu baris Biaya Overhead (Uang Makan) di Buku Kas.
 */
function KartuUangMakan({
  uangMakan, periode, onLunas,
}: {
  uangMakan: UangMakanPeriode;
  periode: { dari: string; sampai: string };
  onLunas: () => void;
}) {
  const [konfirmasi, setKonfirmasi] = useState(false);
  const [proses, setProses] = useState(false);
  const { baris, lunas_pcs, lunas_total } = uangMakan;
  if (baris.length === 0 && lunas_total <= 0) return null;

  const totalPcs = baris.reduce((s, b) => s + b.pcs, 0);
  const totalUang = baris.reduce((s, b) => s + b.total, 0);

  const lunaskan = async () => {
    setProses(true);
    try {
      const r = await lunaskanUangMakan(periode.dari, periode.sampai);
      toast.success(`Uang makan ${rupiah(r.total)} (${r.pcs} pcs) dilunaskan & tercatat di Buku Kas`);
      setKonfirmasi(false);
      onLunas();
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal melunaskan uang makan');
    } finally {
      setProses(false);
    }
  };

  return (
    <div className="bg-[#1A1D1F] border border-[#2A2D31] rounded-xl p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest font-bold text-[#9aa0a6]">
          <UtensilsCrossed className="w-4 h-4" />
          Uang Makan Jahit
        </div>
        <div className="flex items-center gap-3">
          {totalUang > 0 && (
            <>
              <div className="text-lg font-bold text-[#e5c17b]">{rupiah(totalUang)}</div>
              <button
                onClick={() => setKonfirmasi(true)}
                disabled={proses}
                className="flex items-center gap-2 px-3 h-8 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors disabled:opacity-50"
              >
                {proses ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wallet className="w-3.5 h-3.5" />}
                Lunaskan Uang Makan
              </button>
            </>
          )}
        </div>
      </div>

      {baris.length > 0 ? (
        <div className="overflow-x-auto mt-3">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[10px] uppercase tracking-wider text-[#9aa0a6] border-b border-[#2A2D31]">
                <th className="text-left font-medium py-2 pr-3">Kategori</th>
                <th className="text-right font-medium py-2 px-3">Total Pcs Jahit</th>
                <th className="text-right font-medium py-2 px-3">Uang Makan / Pcs</th>
                <th className="text-right font-medium py-2 pl-3">Total</th>
              </tr>
            </thead>
            <tbody>
              {baris.map(b => (
                <tr key={`${b.kategori}-${b.tarif}`} className="border-b border-[#2A2D31]/60">
                  <td className="py-2 pr-3">
                    <div className="text-[#e8eaed] font-medium">Uang makan {b.kategori}</div>
                    <div className="text-[10px] text-[#9aa0a6]">
                      {b.model.map(m => `${m.model} ${m.pcs.toLocaleString('id-ID')}`).join(' · ')}
                    </div>
                  </td>
                  <td className="py-2 px-3 text-right text-[#e8eaed]">{b.pcs.toLocaleString('id-ID')} pcs</td>
                  <td className="py-2 px-3 text-right text-[#9aa0a6]">{rupiah(b.tarif)}</td>
                  <td className="py-2 pl-3 text-right font-bold text-[#e8eaed]">{rupiah(b.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td className="pt-2 pr-3 font-bold text-[#e8eaed]">Total</td>
                <td className="pt-2 px-3 text-right font-bold text-[#e8eaed]">{totalPcs.toLocaleString('id-ID')} pcs</td>
                <td />
                <td className="pt-2 pl-3 text-right font-bold text-[#e5c17b]">{rupiah(totalUang)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <div className="text-sm text-emerald-400 mt-2">Semua uang makan minggu ini sudah dilunaskan.</div>
      )}

      {lunas_total > 0 && (
        <p className="text-[10px] text-emerald-400/80 mt-2">
          Sudah dilunaskan minggu ini: {rupiah(lunas_total)} ({lunas_pcs.toLocaleString('id-ID')} pcs) — tercatat di Buku Kas.
        </p>
      )}
      <p className="text-[10px] text-[#9aa0a6]/70 mt-1">
        Pcs yang sudah selesai dijahit × uang makan di HPP. Yang masih sedang dijahit menyusul setelah selesai.
      </p>

      {konfirmasi && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-[#1A1D1F] border border-[#2A2D31] rounded-xl w-full max-w-sm p-5">
            <h4 className="text-base font-bold text-[#e8eaed] mb-2">Lunaskan uang makan jahit?</h4>
            <div className="bg-[#16181A] border border-[#2A2D31] rounded-lg px-4 py-3 text-sm text-[#e8eaed] mb-4">
              <span className="font-bold text-emerald-400">{rupiah(totalUang)}</span>{' '}
              ({totalPcs.toLocaleString('id-ID')} pcs) dicatat sebagai pengeluaran
              <b> Biaya Overhead – Uang Makan</b> di Buku Kas, tanggal hari ini.
              <p className="text-[10px] text-[#9aa0a6] mt-2">
                Untuk membatalkan, hapus baris tersebut di Buku Kas — uang makan kembali belum dibayar.
              </p>
            </div>
            <div className="flex items-center justify-end gap-3">
              <button
                onClick={() => setKonfirmasi(false)}
                disabled={proses}
                className="px-4 h-9 rounded-lg border border-[#2A2D31] text-[#e8eaed] text-sm hover:bg-[#2A2D31] transition-colors disabled:opacity-50"
              >
                Batal
              </button>
              <button
                onClick={lunaskan}
                disabled={proses}
                className="flex items-center gap-2 px-4 h-9 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition-colors disabled:opacity-50"
              >
                {proses ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wallet className="w-4 h-4" />}
                Ya, Lunaskan
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function KartuTotal({
  icon, label, nilai, waspada, keterangan,
}: {
  icon: React.ReactNode; label: string; nilai: string; waspada?: boolean; keterangan?: string;
}) {
  return (
    <div className="bg-[#1A1D1F] border border-[#2A2D31] rounded-xl p-4">
      <div className={`flex items-center gap-2 text-[10px] uppercase tracking-widest font-bold ${
        waspada ? 'text-orange-400' : 'text-[#9aa0a6]'
      }`}>
        {icon}
        {label}
      </div>
      <div className={`text-xl font-bold mt-2 ${waspada ? 'text-orange-400' : 'text-[#e8eaed]'}`}>
        {nilai}
      </div>
      {keterangan && <div className="text-[10px] text-[#9aa0a6] mt-0.5">{keterangan}</div>}
    </div>
  );
}

// ─── Jendela rincian ─────────────────────────────────────────────────────────

function ModalDetail({
  pekerja, periode, onClose, onLunas, onRefreshLatar,
}: {
  pekerja: RingkasanPekerja;
  periode: { dari: string; sampai: string };
  onClose: () => void;
  onLunas: () => void;
  /** Segarkan kartu ringkasan di belakang modal TANPA menutup modal ini. */
  onRefreshLatar: () => void;
}) {
  const [rincian, setRincian] = useState<DetailPekerjaan[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [konfirmasiLunas, setKonfirmasiLunas] = useState(false);
  const [sedangLunas, setSedangLunas] = useState(false);
  const [tahapTerbuka, setTahapTerbuka] = useState<Set<string>>(new Set());
  const [barisTerpilih, setBarisTerpilih] = useState<Set<string>>(new Set());
  const [konfirmasiLunasTerpilih, setKonfirmasiLunasTerpilih] = useState(false);
  const [konfirmasiHapus, setKonfirmasiHapus] = useState(false);
  const [alasanHapus, setAlasanHapus] = useState('');
  const [sedangProses, setSedangProses] = useState(false);

  // Dikelompokkan per tahap supaya tidak jadi satu tabel panjang campur —
  // terutama untuk upah finishing per-pengiriman yang bisa puluhan baris
  // per tahap dalam satu periode.
  const kelompok = useMemo(() => {
    const map = new Map<string, DetailPekerjaan[]>();
    for (const r of rincian) {
      if (!map.has(r.tahap)) map.set(r.tahap, []);
      map.get(r.tahap)!.push(r);
    }
    return TAHAP_URUTAN
      .filter(t => map.has(t))
      .map(t => {
        const baris = map.get(t)!;
        return {
          tahap: t,
          baris,
          qty: baris.reduce((s, r) => s + r.qty, 0),
          upah: baris.reduce((s, r) => s + r.upah, 0),
        };
      });
  }, [rincian]);

  const toggleTahap = (t: string) => {
    setTahapTerbuka(prev => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t); else next.add(t);
      return next;
    });
  };

  const toggleBaris = (id: string) => {
    setBarisTerpilih(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const { totalTerpilih, daftarTerpilih } = useMemo(() => {
    const daftar = rincian.filter(r => barisTerpilih.has(r.id));
    return { totalTerpilih: daftar.reduce((s, r) => s + r.upah, 0), daftarTerpilih: daftar };
  }, [rincian, barisTerpilih]);

  const muatUlang = () => {
    setIsLoading(true);
    setBarisTerpilih(new Set());
    getDetailPekerja(pekerja.karyawan_id, periode.dari, periode.sampai)
      .then(setRincian)
      .catch(e => toast.error(e.message ?? 'Gagal memuat rincian'))
      .finally(() => setIsLoading(false));
  };

  const prosesLunas = async () => {
    setSedangLunas(true);
    try {
      const hasil = await lunaskanUpahPekerja(pekerja.karyawan_id, periode.dari, periode.sampai);
      toast.success(
        `${hasil.nama} dilunaskan — ${hasil.jumlah_entri} pekerjaan, ${rupiah(hasil.total)}`,
      );
      onLunas();
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal melunaskan upah');
      setSedangLunas(false);
    }
  };

  const prosesLunasTerpilih = async () => {
    setSedangProses(true);
    try {
      const hasil = await lunaskanEntriUpah(daftarTerpilih.map(r => r.id));
      toast.success(`${hasil.jumlah_entri} entri dilunaskan — ${rupiah(hasil.total)}`);
      setKonfirmasiLunasTerpilih(false);
      muatUlang();
      onRefreshLatar();
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal melunaskan entri terpilih');
    } finally {
      setSedangProses(false);
    }
  };

  const prosesHapusTerpilih = async () => {
    if (!alasanHapus.trim()) {
      toast.error('Alasan penghapusan wajib diisi');
      return;
    }
    setSedangProses(true);
    try {
      const hasil = await hapusEntriUpah(daftarTerpilih.map(r => r.id), alasanHapus);
      toast.success(`${hasil.jumlah_entri} entri dibatalkan — ${rupiah(hasil.total)}`);
      setKonfirmasiHapus(false);
      setAlasanHapus('');
      muatUlang();
      onRefreshLatar();
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal menghapus entri terpilih');
    } finally {
      setSedangProses(false);
    }
  };

  useEffect(() => {
    let batal = false;
    getDetailPekerja(pekerja.karyawan_id, periode.dari, periode.sampai)
      .then(d => { if (!batal) setRincian(d); })
      .catch(e => { if (!batal) toast.error(e.message ?? 'Gagal memuat rincian'); })
      .finally(() => { if (!batal) setIsLoading(false); });
    return () => { batal = true; };
  }, [pekerja.karyawan_id, periode.dari, periode.sampai]);

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4">
      <div className="relative bg-[#1A1D1F] border border-[#2A2D31] rounded-xl w-full max-w-4xl shadow-2xl max-h-[90vh] flex flex-col">
        {/* Kepala */}
        <div className="px-6 py-4 border-b border-[#2A2D31] flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-[#e8eaed]">{pekerja.nama}</h3>
            <p className="text-xs text-[#9aa0a6] mt-0.5">
              {pekerja.jabatan}
              <span className="mx-1.5 text-[#2A2D31]">|</span>
              {tanggalPendek(periode.dari)} – {tanggalPanjang(periode.sampai)}
            </p>
          </div>
          <button onClick={onClose} className="text-[#9aa0a6] hover:text-[#e8eaed] transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Ringkasan */}
        <div className="px-6 py-3 border-b border-[#2A2D31] grid grid-cols-3 gap-4 bg-[#16181A]">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">Dikerjakan</div>
            <div className="text-sm font-bold text-[#e8eaed] space-y-0.5">
              {urutkanTahap(pekerja.pcs_per_tahap).map(([t, n]) => (
                <div key={t} className="whitespace-nowrap">
                  <span className="text-[11px] font-normal text-[#9aa0a6]">{TAHAP_LABEL[t] ?? t}</span>{' '}
                  {n.toLocaleString('id-ID')} pcs
                </div>
              ))}
              {urutkanTahap(pekerja.pcs_per_tahap).length === 0 && '-'}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">Perlu Dibayar</div>
            <div className="text-sm font-bold text-orange-400">{rupiah(pekerja.total_upah)}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">Sedang Dikerjakan</div>
            <div className="text-sm font-bold text-sky-300">
              {pekerja.jml_sedang_dikerjakan > 0 ? `${pekerja.jml_sedang_dikerjakan} pekerjaan` : '—'}
            </div>
          </div>
        </div>

        {/* Daftar pekerjaan, dikelompokkan per tahap */}
        <div className="overflow-y-auto flex-1">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-[#9aa0a6] text-sm">
              <Loader2 className="w-5 h-5 animate-spin text-[#e5c17b]" />
              Memuat rincian pekerjaan...
            </div>
          ) : rincian.length === 0 ? (
            <div className="py-16 text-center text-sm text-[#9aa0a6]">
              Tidak ada rincian pekerjaan pada periode ini.
            </div>
          ) : (
            <div className="divide-y divide-[#2A2D31]">
              {kelompok.map(g => {
                const terbuka = tahapTerbuka.has(g.tahap);
                return (
                  <div key={g.tahap}>
                    <button
                      onClick={() => toggleTahap(g.tahap)}
                      className="w-full flex items-center justify-between gap-3 px-6 py-3 hover:bg-[#1E2124] transition-colors text-left"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ChevronDown className={`w-4 h-4 text-[#9aa0a6] shrink-0 transition-transform ${terbuka ? 'rotate-180' : ''}`} />
                        <span className="text-sm font-bold text-[#e8eaed]">
                          {TAHAP_LABEL[g.tahap] ?? g.tahap}
                        </span>
                        <span className="text-[10px] text-[#9aa0a6]">
                          {g.baris.length} item · {g.qty.toLocaleString('id-ID')} pcs
                        </span>
                      </div>
                      <span className="text-sm font-bold text-[#e5c17b] shrink-0">
                        {rupiah(g.upah)}
                      </span>
                    </button>

                    {terbuka && (
                      <table className="w-full text-sm">
                        <thead className="bg-[#0D0E10] text-[10px] uppercase tracking-widest text-[#9aa0a6]">
                          <tr>
                            <th className="px-4 py-2 text-left font-bold w-8"></th>
                            <th className="px-4 py-2 text-left font-bold">Tanggal</th>
                            <th className="px-4 py-2 text-left font-bold">Artikel</th>
                            <th className="px-4 py-2 text-left font-bold">PO</th>
                            <th className="px-4 py-2 text-center font-bold">Qty</th>
                            <th className="px-4 py-2 text-right font-bold">Harga/Pcs</th>
                            <th className="px-4 py-2 text-right font-bold">Upah</th>
                            <th className="px-4 py-2 text-center font-bold">Bayar</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#2A2D31]/60">
                          {g.baris.map(r => (
                            <tr
                              key={r.id}
                              className={`hover:bg-[#1E2124] transition-colors ${barisTerpilih.has(r.id) ? 'bg-[#e5c17b]/5' : ''}`}
                            >
                              <td className="px-4 py-2.5">
                                {bisaDipilih(r) && (
                                  <input
                                    type="checkbox"
                                    checked={barisTerpilih.has(r.id)}
                                    onChange={() => toggleBaris(r.id)}
                                    className="w-3.5 h-3.5 rounded border-[#2A2D31] accent-[#e5c17b] cursor-pointer"
                                    title="Pilih untuk lunaskan/hapus per baris"
                                  />
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-xs text-[#9aa0a6] whitespace-nowrap">
                                {tanggalPendek(r.tanggal)}
                              </td>
                              <td className="px-4 py-2.5">
                                <div className="text-xs font-medium text-[#e8eaed]">{r.model_nama}</div>
                                <div className="text-[10px] text-[#9aa0a6] mt-0.5">
                                  {r.warna} · {r.size}
                                  <span className="mx-1.5 text-[#2A2D31]">|</span>
                                  <span className="font-mono">{r.barcode}</span>
                                </div>
                              </td>
                              <td className="px-4 py-2.5">
                                <div className="font-mono text-xs text-[#e5c17b]">{r.no_po}</div>
                                <div className="text-[10px] text-[#9aa0a6] mt-0.5">{r.klien_nama}</div>
                              </td>
                              <td className="px-4 py-2.5 text-center text-xs font-semibold text-[#e8eaed]">
                                {r.qty}
                              </td>
                              <td className="px-4 py-2.5 text-right text-xs text-[#9aa0a6] whitespace-nowrap">
                                {r.harga_per_pcs > 0 ? rupiah(r.harga_per_pcs) : '—'}
                              </td>
                              <td className="px-4 py-2.5 text-right text-xs font-semibold text-[#e5c17b] whitespace-nowrap">
                                {rupiah(r.upah)}
                              </td>
                              <td className="px-4 py-2.5 text-center">
                                {r.keadaan === 'sedang_dikerjakan' ? (
                                  <span className="text-[9px] font-bold uppercase tracking-wider px-2 py-1 rounded-full bg-sky-500/10 text-sky-300 border border-sky-500/20 whitespace-nowrap">
                                    Sedang dikerjakan
                                  </span>
                                ) : (
                                  <span className="text-[9px] font-bold uppercase tracking-wider px-2 py-1 rounded-full bg-orange-500/10 text-orange-400 border border-orange-500/20 whitespace-nowrap">
                                    Perlu dibayar
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {barisTerpilih.size > 0 && (
          <div className="px-6 py-2.5 border-t border-[#2A2D31] bg-[#16181A] flex items-center justify-between gap-3">
            <span className="text-xs text-[#e8eaed]">
              <span className="font-bold text-[#e5c17b]">{barisTerpilih.size}</span> baris dipilih
              <span className="text-[#9aa0a6]"> · {rupiah(totalTerpilih)}</span>
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setBarisTerpilih(new Set())}
                className="text-[10px] text-[#9aa0a6] hover:text-[#e8eaed] underline underline-offset-2"
              >
                Batal pilih
              </button>
              <button
                onClick={() => setKonfirmasiLunasTerpilih(true)}
                className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors"
              >
                <CheckSquare className="w-3.5 h-3.5" />
                Lunaskan Terpilih
              </button>
              <button
                onClick={() => setKonfirmasiHapus(true)}
                className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-red-600/90 hover:bg-red-500 text-white text-xs font-bold transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Hapus Terpilih
              </button>
            </div>
          </div>
        )}

        <div className="px-6 py-3 border-t border-[#2A2D31] flex items-center justify-between gap-3">
          <span className="text-[10px] text-[#9aa0a6] flex items-center gap-1.5">
            <Scissors className="w-3 h-3" />
            {rincian.length} pekerjaan tercatat
          </span>
          <div className="flex items-center gap-3">
            {pekerja.total_upah > 0 && (
              <button
                onClick={() => setKonfirmasiLunas(true)}
                disabled={sedangLunas}
                className="flex items-center gap-2 px-4 h-9 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition-colors disabled:opacity-50"
              >
                {sedangLunas
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : <Wallet className="w-4 h-4" />}
                Tandai Lunas
              </button>
            )}
            <button
              onClick={onClose}
              className="px-4 h-9 rounded-lg border border-[#2A2D31] text-[#e8eaed] text-sm hover:bg-[#2A2D31] transition-colors"
            >
              Tutup
            </button>
          </div>
        </div>

        {konfirmasiLunas && (
          <div className="absolute inset-0 bg-black/80 flex items-center justify-center p-4 rounded-xl">
            <div className="bg-[#1A1D1F] border border-[#2A2D31] rounded-xl w-full max-w-sm p-5">
              <h4 className="text-base font-bold text-[#e8eaed] mb-2">Lunaskan upah {pekerja.nama}?</h4>
              <div className="bg-[#16181A] border border-[#2A2D31] rounded-lg px-4 py-3 text-sm text-[#e8eaed] mb-4">
                <span className="font-bold text-emerald-400">{rupiah(pekerja.total_upah)}</span>{' '}
                dari {pekerja.jml_belum_dibayar + pekerja.jml_sedang_dikerjakan} pekerjaan akan ditandai sudah dibayar.
                {pekerja.jml_sedang_dikerjakan > 0 && (
                  <p className="text-[10px] text-sky-300 mt-2">
                    Termasuk {pekerja.jml_sedang_dikerjakan} pekerjaan yang masih berjalan
                    ({rupiah(pekerja.upah_perkiraan)}) — dibayar dimuka sekarang, jadi tidak
                    akan tertagih lagi minggu depan saat selesai.
                  </p>
                )}
                <p className="text-[10px] text-[#9aa0a6] mt-2">
                  Setelah ini {pekerja.nama} tidak lagi muncul di halaman ini.
                </p>
              </div>
              <div className="flex items-center justify-end gap-3">
                <button
                  onClick={() => setKonfirmasiLunas(false)}
                  disabled={sedangLunas}
                  className="px-4 h-9 rounded-lg border border-[#2A2D31] text-[#e8eaed] text-sm hover:bg-[#2A2D31] transition-colors disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  onClick={prosesLunas}
                  disabled={sedangLunas}
                  className="flex items-center gap-2 px-4 h-9 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition-colors disabled:opacity-50"
                >
                  {sedangLunas
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <Wallet className="w-4 h-4" />}
                  Ya, Lunaskan
                </button>
              </div>
            </div>
          </div>
        )}

        {konfirmasiLunasTerpilih && (
          <div className="absolute inset-0 bg-black/80 flex items-center justify-center p-4 rounded-xl">
            <div className="bg-[#1A1D1F] border border-[#2A2D31] rounded-xl w-full max-w-sm p-5">
              <h4 className="text-base font-bold text-[#e8eaed] mb-2">
                Lunaskan {barisTerpilih.size} baris terpilih?
              </h4>
              <div className="bg-[#16181A] border border-[#2A2D31] rounded-lg px-4 py-3 text-sm text-[#e8eaed] mb-4">
                <span className="font-bold text-emerald-400">{rupiah(totalTerpilih)}</span>{' '}
                akan ditandai sudah dibayar untuk baris yang dipilih saja.
              </div>
              <div className="flex items-center justify-end gap-3">
                <button
                  onClick={() => setKonfirmasiLunasTerpilih(false)}
                  disabled={sedangProses}
                  className="px-4 h-9 rounded-lg border border-[#2A2D31] text-[#e8eaed] text-sm hover:bg-[#2A2D31] transition-colors disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  onClick={prosesLunasTerpilih}
                  disabled={sedangProses}
                  className="flex items-center gap-2 px-4 h-9 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition-colors disabled:opacity-50"
                >
                  {sedangProses
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <CheckSquare className="w-4 h-4" />}
                  Ya, Lunaskan
                </button>
              </div>
            </div>
          </div>
        )}

        {konfirmasiHapus && (
          <div className="absolute inset-0 bg-black/80 flex items-center justify-center p-4 rounded-xl">
            <div className="bg-[#1A1D1F] border border-[#2A2D31] rounded-xl w-full max-w-sm p-5">
              <h4 className="text-base font-bold text-[#e8eaed] mb-2">
                Hapus {barisTerpilih.size} baris terpilih?
              </h4>
              <div className="bg-[#16181A] border border-[#2A2D31] rounded-lg px-4 py-3 text-sm text-[#e8eaed] mb-4">
                <span className="font-bold text-red-400">{rupiah(totalTerpilih)}</span>{' '}
                akan dibatalkan karena kesalahan pembayaran. Baris ini tidak akan dihitung lagi
                di manapun, tapi jejaknya tetap tersimpan di log audit.
              </div>
              <label className="block text-[10px] uppercase tracking-wider text-[#9aa0a6] mb-1.5">
                Alasan penghapusan <span className="text-red-400">*</span>
              </label>
              <textarea
                value={alasanHapus}
                onChange={e => setAlasanHapus(e.target.value)}
                placeholder="Contoh: salah artikel, double input, salah qty..."
                rows={2}
                className="w-full bg-[#16181A] border border-[#2A2D31] rounded-lg px-3 py-2 text-sm text-[#e8eaed] placeholder:text-[#9aa0a6]/50 mb-4 focus:outline-none focus:border-[#e5c17b]/50 resize-none"
              />
              <div className="flex items-center justify-end gap-3">
                <button
                  onClick={() => { setKonfirmasiHapus(false); setAlasanHapus(''); }}
                  disabled={sedangProses}
                  className="px-4 h-9 rounded-lg border border-[#2A2D31] text-[#e8eaed] text-sm hover:bg-[#2A2D31] transition-colors disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  onClick={prosesHapusTerpilih}
                  disabled={sedangProses || !alasanHapus.trim()}
                  className="flex items-center gap-2 px-4 h-9 rounded-lg bg-red-600/90 hover:bg-red-500 text-white text-sm font-bold transition-colors disabled:opacity-50"
                >
                  {sedangProses
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <Trash2 className="w-4 h-4" />}
                  Ya, Hapus
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Jendela riwayat (yang sudah lunas) ─────────────────────────────────────

function ModalRiwayat({
  pekerja, periode, onClose, onBatal,
}: {
  pekerja: RingkasanRiwayat;
  periode: { dari: string; sampai: string };
  onClose: () => void;
  /** Dipanggil setelah pembatalan berhasil — menutup modal & menyegarkan kedua tab. */
  onBatal: () => void;
}) {
  const [rincian, setRincian] = useState<DetailPekerjaan[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [tahapTerbuka, setTahapTerbuka] = useState<Set<string>>(new Set());
  const [barisTerpilih, setBarisTerpilih] = useState<Set<string>>(new Set());
  const [konfirmasiHapus, setKonfirmasiHapus] = useState(false);
  const [alasanHapus, setAlasanHapus] = useState('');
  const [sedangProses, setSedangProses] = useState(false);

  const kelompok = useMemo(() => {
    const map = new Map<string, DetailPekerjaan[]>();
    for (const r of rincian) {
      if (!map.has(r.tahap)) map.set(r.tahap, []);
      map.get(r.tahap)!.push(r);
    }
    return TAHAP_URUTAN
      .filter(t => map.has(t))
      .map(t => {
        const baris = map.get(t)!;
        return {
          tahap: t,
          baris,
          qty: baris.reduce((s, r) => s + r.qty, 0),
          upah: baris.reduce((s, r) => s + r.upah, 0),
        };
      });
  }, [rincian]);

  const toggleTahap = (t: string) => {
    setTahapTerbuka(prev => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t); else next.add(t);
      return next;
    });
  };

  const toggleBaris = (id: string) => {
    setBarisTerpilih(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const { totalTerpilih, daftarTerpilih } = useMemo(() => {
    const daftar = rincian.filter(r => barisTerpilih.has(r.id));
    return { totalTerpilih: daftar.reduce((s, r) => s + r.upah, 0), daftarTerpilih: daftar };
  }, [rincian, barisTerpilih]);

  useEffect(() => {
    let batal = false;
    getDetailRiwayatPekerja(pekerja.karyawan_id, periode.dari, periode.sampai)
      .then(d => { if (!batal) setRincian(d); })
      .catch(e => { if (!batal) toast.error(e.message ?? 'Gagal memuat rincian riwayat'); })
      .finally(() => { if (!batal) setIsLoading(false); });
    return () => { batal = true; };
  }, [pekerja.karyawan_id, periode.dari, periode.sampai]);

  const prosesHapusTerpilih = async () => {
    if (!alasanHapus.trim()) {
      toast.error('Alasan penghapusan wajib diisi');
      return;
    }
    setSedangProses(true);
    try {
      const hasil = await hapusEntriUpah(daftarTerpilih.map(r => r.id), alasanHapus);
      toast.success(`${hasil.jumlah_entri} pembayaran dibatalkan — ${rupiah(hasil.total)}`);
      onBatal();
    } catch (e: any) {
      toast.error(e.message ?? 'Gagal membatalkan pembayaran terpilih');
      setSedangProses(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4">
      <div className="relative bg-[#1A1D1F] border border-[#2A2D31] rounded-xl w-full max-w-4xl shadow-2xl max-h-[90vh] flex flex-col">
        {/* Kepala */}
        <div className="px-6 py-4 border-b border-[#2A2D31] flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-[#e8eaed]">{pekerja.nama}</h3>
            <p className="text-xs text-[#9aa0a6] mt-0.5">
              {pekerja.jabatan}
              <span className="mx-1.5 text-[#2A2D31]">|</span>
              Dibayar {tanggalPendek(periode.dari)} – {tanggalPanjang(periode.sampai)}
            </p>
          </div>
          <button onClick={onClose} className="text-[#9aa0a6] hover:text-[#e8eaed] transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Ringkasan */}
        <div className="px-6 py-3 border-b border-[#2A2D31] grid grid-cols-3 gap-4 bg-[#16181A]">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">Dikerjakan</div>
            <div className="text-sm font-bold text-[#e8eaed] space-y-0.5">
              {urutkanTahap(pekerja.pcs_per_tahap).map(([t, n]) => (
                <div key={t} className="whitespace-nowrap">
                  <span className="text-[11px] font-normal text-[#9aa0a6]">{TAHAP_LABEL[t] ?? t}</span>{' '}
                  {n.toLocaleString('id-ID')} pcs
                </div>
              ))}
              {urutkanTahap(pekerja.pcs_per_tahap).length === 0 && '-'}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">Sudah Dibayar</div>
            <div className="text-sm font-bold text-emerald-400">{rupiah(pekerja.total_upah)}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#9aa0a6]">Dibayar Terakhir</div>
            <div className="text-sm font-bold text-[#e8eaed]">{tanggalPanjang(pekerja.tanggal_bayar_terakhir)}</div>
          </div>
        </div>

        {/* Daftar pekerjaan, dikelompokkan per tahap */}
        <div className="overflow-y-auto flex-1">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-[#9aa0a6] text-sm">
              <Loader2 className="w-5 h-5 animate-spin text-[#e5c17b]" />
              Memuat rincian pembayaran...
            </div>
          ) : rincian.length === 0 ? (
            <div className="py-16 text-center text-sm text-[#9aa0a6]">
              Tidak ada rincian pembayaran pada periode ini.
            </div>
          ) : (
            <div className="divide-y divide-[#2A2D31]">
              {kelompok.map(g => {
                const terbuka = tahapTerbuka.has(g.tahap);
                return (
                  <div key={g.tahap}>
                    <button
                      onClick={() => toggleTahap(g.tahap)}
                      className="w-full flex items-center justify-between gap-3 px-6 py-3 hover:bg-[#1E2124] transition-colors text-left"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ChevronDown className={`w-4 h-4 text-[#9aa0a6] shrink-0 transition-transform ${terbuka ? 'rotate-180' : ''}`} />
                        <span className="text-sm font-bold text-[#e8eaed]">
                          {TAHAP_LABEL[g.tahap] ?? g.tahap}
                        </span>
                        <span className="text-[10px] text-[#9aa0a6]">
                          {g.baris.length} item · {g.qty.toLocaleString('id-ID')} pcs
                        </span>
                      </div>
                      <span className="text-sm font-bold text-emerald-400 shrink-0">
                        {rupiah(g.upah)}
                      </span>
                    </button>

                    {terbuka && (
                      <table className="w-full text-sm">
                        <thead className="bg-[#0D0E10] text-[10px] uppercase tracking-widest text-[#9aa0a6]">
                          <tr>
                            <th className="px-4 py-2 text-left font-bold w-8"></th>
                            <th className="px-4 py-2 text-left font-bold">Tgl Kerja</th>
                            <th className="px-4 py-2 text-left font-bold">Tgl Bayar</th>
                            <th className="px-4 py-2 text-left font-bold">Artikel</th>
                            <th className="px-4 py-2 text-left font-bold">PO</th>
                            <th className="px-4 py-2 text-center font-bold">Qty</th>
                            <th className="px-4 py-2 text-right font-bold">Harga/Pcs</th>
                            <th className="px-4 py-2 text-right font-bold">Upah</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#2A2D31]/60">
                          {g.baris.map(r => (
                            <tr
                              key={r.id}
                              className={`hover:bg-[#1E2124] transition-colors ${barisTerpilih.has(r.id) ? 'bg-[#e5c17b]/5' : ''}`}
                            >
                              <td className="px-4 py-2.5">
                                {UUID_REGEX.test(r.id) && (
                                  <input
                                    type="checkbox"
                                    checked={barisTerpilih.has(r.id)}
                                    onChange={() => toggleBaris(r.id)}
                                    className="w-3.5 h-3.5 rounded border-[#2A2D31] accent-red-500 cursor-pointer"
                                    title="Pilih untuk batalkan pembayaran"
                                  />
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-xs text-[#9aa0a6] whitespace-nowrap">
                                {tanggalPendek(r.tanggal)}
                              </td>
                              <td className="px-4 py-2.5 text-xs text-[#9aa0a6] whitespace-nowrap">
                                {r.tanggal_bayar ? tanggalPendek(r.tanggal_bayar) : '—'}
                              </td>
                              <td className="px-4 py-2.5">
                                <div className="text-xs font-medium text-[#e8eaed]">{r.model_nama}</div>
                                <div className="text-[10px] text-[#9aa0a6] mt-0.5">
                                  {r.warna} · {r.size}
                                  <span className="mx-1.5 text-[#2A2D31]">|</span>
                                  <span className="font-mono">{r.barcode}</span>
                                </div>
                              </td>
                              <td className="px-4 py-2.5">
                                <div className="font-mono text-xs text-[#e5c17b]">{r.no_po}</div>
                                <div className="text-[10px] text-[#9aa0a6] mt-0.5">{r.klien_nama}</div>
                              </td>
                              <td className="px-4 py-2.5 text-center text-xs font-semibold text-[#e8eaed]">
                                {r.qty}
                              </td>
                              <td className="px-4 py-2.5 text-right text-xs text-[#9aa0a6] whitespace-nowrap">
                                {r.harga_per_pcs > 0 ? rupiah(r.harga_per_pcs) : '—'}
                              </td>
                              <td className="px-4 py-2.5 text-right text-xs font-semibold text-emerald-400 whitespace-nowrap">
                                {rupiah(r.upah)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {barisTerpilih.size > 0 && (
          <div className="px-6 py-2.5 border-t border-[#2A2D31] bg-[#16181A] flex items-center justify-between gap-3">
            <span className="text-xs text-[#e8eaed]">
              <span className="font-bold text-[#e5c17b]">{barisTerpilih.size}</span> baris dipilih
              <span className="text-[#9aa0a6]"> · {rupiah(totalTerpilih)}</span>
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setBarisTerpilih(new Set())}
                className="text-[10px] text-[#9aa0a6] hover:text-[#e8eaed] underline underline-offset-2"
              >
                Batal pilih
              </button>
              <button
                onClick={() => setKonfirmasiHapus(true)}
                className="flex items-center gap-1.5 px-3 h-8 rounded-lg bg-red-600/90 hover:bg-red-500 text-white text-xs font-bold transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Batalkan Pembayaran
              </button>
            </div>
          </div>
        )}

        <div className="px-6 py-3 border-t border-[#2A2D31] flex items-center justify-between gap-3">
          <span className="text-[10px] text-[#9aa0a6] flex items-center gap-1.5">
            <Scissors className="w-3 h-3" />
            {rincian.length} pekerjaan tercatat lunas
          </span>
          <button
            onClick={onClose}
            className="px-4 h-9 rounded-lg border border-[#2A2D31] text-[#e8eaed] text-sm hover:bg-[#2A2D31] transition-colors"
          >
            Tutup
          </button>
        </div>

        {konfirmasiHapus && (
          <div className="absolute inset-0 bg-black/80 flex items-center justify-center p-4 rounded-xl">
            <div className="bg-[#1A1D1F] border border-[#2A2D31] rounded-xl w-full max-w-sm p-5">
              <h4 className="text-base font-bold text-[#e8eaed] mb-2">
                Batalkan {barisTerpilih.size} pembayaran terpilih?
              </h4>
              <div className="bg-[#16181A] border border-[#2A2D31] rounded-lg px-4 py-3 text-sm text-[#e8eaed] mb-4">
                <span className="font-bold text-red-400">{rupiah(totalTerpilih)}</span>{' '}
                akan ditandai batal karena kesalahan pembayaran. Baris ini akan hilang dari
                riwayat, tapi jejaknya tetap tersimpan di log audit.
              </div>
              <label className="block text-[10px] uppercase tracking-wider text-[#9aa0a6] mb-1.5">
                Alasan pembatalan <span className="text-red-400">*</span>
              </label>
              <textarea
                value={alasanHapus}
                onChange={e => setAlasanHapus(e.target.value)}
                placeholder="Contoh: salah pencet lunaskan, salah nominal..."
                rows={2}
                className="w-full bg-[#16181A] border border-[#2A2D31] rounded-lg px-3 py-2 text-sm text-[#e8eaed] placeholder:text-[#9aa0a6]/50 mb-4 focus:outline-none focus:border-[#e5c17b]/50 resize-none"
              />
              <div className="flex items-center justify-end gap-3">
                <button
                  onClick={() => { setKonfirmasiHapus(false); setAlasanHapus(''); }}
                  disabled={sedangProses}
                  className="px-4 h-9 rounded-lg border border-[#2A2D31] text-[#e8eaed] text-sm hover:bg-[#2A2D31] transition-colors disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  onClick={prosesHapusTerpilih}
                  disabled={sedangProses || !alasanHapus.trim()}
                  className="flex items-center gap-2 px-4 h-9 rounded-lg bg-red-600/90 hover:bg-red-500 text-white text-sm font-bold transition-colors disabled:opacity-50"
                >
                  {sedangProses
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <Trash2 className="w-4 h-4" />}
                  Ya, Batalkan
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
