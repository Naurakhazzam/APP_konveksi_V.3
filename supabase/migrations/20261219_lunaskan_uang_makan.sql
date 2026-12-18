-- 19 Des 2026: Uang makan jahit bisa dilunaskan dari Overview Pekerja dan
-- otomatis menjadi pengeluaran Biaya Overhead (sub "Uang Makan") di Buku Kas.
-- Uang makan TIDAK lagi diinput manual di Buku Kas.
--
-- Aturan:
--  * Dasar: setiap entri upah jahit (gaji_ledger 'Upah jahit - ...', selesai/rework,
--    tidak dibatalkan) = pcs selesai jahit × komponen HPP "Makan".
--  * Status lunas uang makan dicatat sendiri (uang_makan_lunas), lepas dari status
--    upahnya — upah boleh dilunaskan duluan tanpa menghilangkan uang makan.
--  * Hanya yang sudah selesai dijahit; yang sedang dijahit menyusul saat selesai.
--  * Mulai siklus 12 Des 2026 (sebelumnya uang makan dicatat manual).
--  * Hapus baris Buku Kas-nya → catatan lunas ikut terhapus (kembali belum dibayar).

CREATE TABLE IF NOT EXISTS public.uang_makan_lunas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL DEFAULT 'STX-001',
  gaji_ledger_id uuid NOT NULL UNIQUE REFERENCES gaji_ledger(id) ON DELETE CASCADE,
  buku_kas_id uuid NOT NULL REFERENCES buku_kas(id) ON DELETE CASCADE,
  karyawan_id uuid REFERENCES karyawan(id),
  qty int NOT NULL,
  tarif numeric NOT NULL,
  nominal numeric NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS uang_makan_lunas_buku_kas_idx ON public.uang_makan_lunas(buku_kas_id);
ALTER TABLE public.uang_makan_lunas ENABLE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS public.uang_makan_jahit_per_pekerja(date, date, text);
DROP FUNCTION IF EXISTS public.uang_makan_jahit_periode(date, date, text);
DROP FUNCTION IF EXISTS public._uang_makan_jahit_baris(date, date, text);

-- Baris dasar: satu entri upah jahit pada periode beserta tarif makan & status lunasnya
CREATE FUNCTION public._uang_makan_jahit_baris(p_dari date, p_sampai date, p_tenant_id text)
 RETURNS TABLE(gaji_ledger_id uuid, karyawan_id uuid, kategori text, tarif numeric, model text,
               qty int, lunas boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
SELECT g.id, g.karyawan_id,
       COALESCE(kp.nama, 'Tanpa kategori'),
       COALESCE(mk.tarif, 0),
       COALESCE(mp.nama, '-'),
       COALESCE(sl.qty, 0)::int,
       (uml.id IS NOT NULL)
FROM gaji_ledger g
JOIN bundle b ON b.id::text = g.sumber_id
JOIN po_item pi ON pi.id = b.po_item_id
LEFT JOIN produk pr ON pr.id = pi.produk_id
LEFT JOIN model_produk mp ON mp.id = pr.model_id
LEFT JOIN kategori_produk kp ON kp.id = mp.kategori_id
LEFT JOIN LATERAL (
  SELECT s.qty FROM scan_log s
  WHERE s.bundle_id = b.id AND s.tahap::text = 'jahit'
    AND s.tipe = 'selesai' AND s.tenant_id = p_tenant_id
  ORDER BY s.created_at DESC LIMIT 1
) sl ON TRUE
LEFT JOIN LATERAL (
  SELECT SUM(hi.qty * hi.harga_satuan) AS tarif
  FROM hpp_item hi JOIN hpp_komponen hk ON hk.id = hi.komponen_id AND hk.nama = 'Makan'
  WHERE hi.produk_id = pi.produk_id AND hi.tenant_id = p_tenant_id
) mk ON TRUE
LEFT JOIN uang_makan_lunas uml ON uml.gaji_ledger_id = g.id
WHERE g.tenant_id = p_tenant_id
  AND g.karyawan_id IS NOT NULL
  AND g.status <> 'cancelled'
  AND g.tanggal BETWEEN GREATEST(p_dari, DATE '2026-12-12') AND p_sampai
  AND split_part(g.keterangan, ' ', 2) = 'jahit'
  AND g.tipe IN ('selesai', 'rework')
  AND COALESCE(sl.qty, 0) > 0;
$function$;

-- Tabel per kategori × tarif (yang BELUM dibayar) + jumlah yang sudah dilunaskan
CREATE FUNCTION public.uang_makan_jahit_periode(p_dari date, p_sampai date, p_tenant_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
WITH dasar AS (
  SELECT * FROM _uang_makan_jahit_baris(p_dari, p_sampai, p_tenant_id)
),
per_model AS (
  SELECT kategori, tarif, model, SUM(qty)::int AS pcs
  FROM dasar WHERE NOT lunas GROUP BY 1, 2, 3
)
SELECT jsonb_build_object(
  'baris', COALESCE((
    SELECT jsonb_agg(to_jsonb(x) ORDER BY x.total DESC, x.kategori)
    FROM (
      SELECT kategori, tarif, SUM(pcs)::int AS pcs, (SUM(pcs) * tarif)::numeric AS total,
             jsonb_agg(jsonb_build_object('model', model, 'pcs', pcs) ORDER BY pcs DESC, model) AS model
      FROM per_model GROUP BY kategori, tarif
    ) x), '[]'::jsonb),
  'lunas_pcs', COALESCE((SELECT SUM(qty) FROM dasar WHERE lunas), 0),
  'lunas_total', COALESCE((SELECT SUM(qty * tarif) FROM dasar WHERE lunas), 0)
);
$function$;

-- Uang makan BELUM dibayar per penjahit (untuk angka Perlu Dibayar)
CREATE FUNCTION public.uang_makan_jahit_per_pekerja(p_dari date, p_sampai date, p_tenant_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
SELECT COALESCE(jsonb_object_agg(karyawan_id, total), '{}'::jsonb)
FROM (
  SELECT karyawan_id, SUM(qty * tarif)::numeric AS total
  FROM _uang_makan_jahit_baris(p_dari, p_sampai, p_tenant_id)
  WHERE NOT lunas
  GROUP BY karyawan_id
) x;
$function$;

-- Lunaskan semua uang makan jahit yang belum dibayar pada periode → 1 baris Buku Kas
CREATE OR REPLACE FUNCTION public.lunaskan_uang_makan(p_dari date, p_sampai date, p_user_id uuid, p_tenant_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_total numeric; v_pcs int; v_rincian text; v_kas uuid;
  v_komponen uuid; v_sub uuid;
BEGIN
  DROP TABLE IF EXISTS _um;
  CREATE TEMP TABLE _um ON COMMIT DROP AS
  SELECT * FROM _uang_makan_jahit_baris(p_dari, p_sampai, p_tenant_id) WHERE NOT lunas AND tarif > 0;

  SELECT COALESCE(SUM(qty * tarif), 0), COALESCE(SUM(qty), 0) INTO v_total, v_pcs FROM _um;
  IF v_total <= 0 THEN
    RAISE EXCEPTION 'Tidak ada uang makan yang perlu dilunaskan pada periode ini';
  END IF;

  SELECT string_agg(kategori || ' ' || pcs || ' pcs', ', ' ORDER BY pcs DESC) INTO v_rincian
  FROM (SELECT kategori, SUM(qty) pcs FROM _um GROUP BY kategori) s;

  SELECT id INTO v_komponen FROM hpp_komponen WHERE nama = 'Makan' AND kategori = 'overhead' LIMIT 1;
  SELECT id INTO v_sub FROM overhead_sub
   WHERE tenant_id = p_tenant_id AND hpp_komponen_id = v_komponen AND aktif
   ORDER BY urutan LIMIT 1;

  INSERT INTO buku_kas (tenant_id, tanggal, tipe, kategori, nominal, keterangan,
                        komponen_id, overhead_sub_id, qty, satuan, created_by)
  VALUES (p_tenant_id, CURRENT_DATE, 'keluar', 'Biaya Overhead', v_total,
          'Uang makan jahit ' || to_char(p_dari, 'DD/MM') || '–' || to_char(p_sampai, 'DD/MM/YYYY')
            || ' (' || v_rincian || ')',
          v_komponen, v_sub, v_pcs, 'pcs', p_user_id)
  RETURNING id INTO v_kas;

  INSERT INTO uang_makan_lunas (tenant_id, gaji_ledger_id, buku_kas_id, karyawan_id, qty, tarif, nominal, created_by)
  SELECT p_tenant_id, gaji_ledger_id, v_kas, karyawan_id, qty, tarif, qty * tarif, p_user_id FROM _um;

  INSERT INTO audit_log (user_id, modul, aksi, target, metadata, tenant_id)
  VALUES (p_user_id, 'penggajian', 'lunaskan_uang_makan', v_kas::text,
          jsonb_build_object('dari', p_dari, 'sampai', p_sampai, 'pcs', v_pcs, 'total', v_total), p_tenant_id);

  RETURN jsonb_build_object('total', v_total, 'pcs', v_pcs, 'buku_kas_id', v_kas);
END;
$function$;
