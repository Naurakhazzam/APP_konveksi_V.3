-- ─── Batal Stok Masuk ───────────────────────────────────────────────────────
-- Masalah (18 Des 2026): menghapus baris Buku Kas dari Stok Masuk hanya menghapus
-- baris kasnya; LOT, jurnal pembelian, tambahan stok & pelunasan harga aksesori
-- tetap ada. Sekarang menghapus baris itu membatalkan Stok Masuk secara utuh.

CREATE OR REPLACE FUNCTION public.batal_stok_masuk(p_batch_id uuid, p_user_id uuid, p_tenant_id text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_b      RECORD;
  v_item   RECORD;
  v_jenis  text;
  v_balik  numeric;
BEGIN
  SELECT * INTO v_b FROM inventory_batch
  WHERE id = p_batch_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LOT stok masuk tidak ditemukan'; END IF;

  SELECT jenis INTO v_jenis FROM jurnal_entry WHERE id = v_b.jurnal_entry_id;
  IF v_jenis IS DISTINCT FROM 'pembelian_bahan' THEN
    RAISE EXCEPTION 'LOT ini bukan dari Stok Masuk, tidak bisa dibatalkan di sini';
  END IF;

  SELECT id, nama, stok_aktual INTO v_item FROM inventory_item
  WHERE id = v_b.inventory_item_id FOR UPDATE;

  IF EXISTS (SELECT 1 FROM pemakaian_bahan WHERE inventory_batch_id = p_batch_id) THEN
    RAISE EXCEPTION 'Stok masuk % sudah dipakai cutting — tidak bisa dihapus. Koreksi lewat Stock Opname.', v_item.nama;
  END IF;

  -- pemakaian aksesori yang dilunasi LOT ini kembali "menunggu harga"
  v_balik := _batal_pelunasan_batch(p_batch_id, p_tenant_id);

  UPDATE inventory_item SET stok_aktual = stok_aktual - v_b.qty_awal WHERE id = v_b.inventory_item_id;

  INSERT INTO audit_log (user_id, modul, aksi, target, metadata, tenant_id)
  SELECT COALESCE(p_user_id, j.created_by), 'inventory', 'Batal Stok Masuk', v_item.nama,
          jsonb_build_object('batch_id', p_batch_id, 'qty', v_b.qty_awal, 'harga_satuan', v_b.harga_satuan,
                             'tanggal_masuk', v_b.tanggal_masuk, 'qty_kembali_tunggu_harga', v_balik),
          p_tenant_id
  FROM (SELECT created_by FROM jurnal_entry WHERE id = v_b.jurnal_entry_id) j
  WHERE COALESCE(p_user_id, j.created_by) IS NOT NULL;

  -- baris Buku Kas ikut terhapus (FK ON DELETE CASCADE)
  DELETE FROM inventory_batch WHERE id = p_batch_id;
  DELETE FROM jurnal_entry WHERE id = v_b.jurnal_entry_id;


  RETURN jsonb_build_object('qty', v_b.qty_awal, 'stok_baru', v_item.stok_aktual - v_b.qty_awal,
                            'qty_kembali_tunggu_harga', v_balik);
END $function$;

-- Hapus baris kas Stok Masuk ⇒ batalkan Stok Masuk-nya.
-- Saat LOT dihapus (cascade), LOT sudah tidak ada sehingga trigger tidak berulang.
CREATE OR REPLACE FUNCTION public._trg_buku_kas_batal_stok_masuk()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM inventory_batch WHERE id = OLD.inventory_batch_id) THEN
    PERFORM batal_stok_masuk(OLD.inventory_batch_id, auth.uid(), OLD.tenant_id);
  END IF;
  RETURN OLD;
END $function$;

DROP TRIGGER IF EXISTS trg_buku_kas_batal_stok_masuk ON buku_kas;
CREATE TRIGGER trg_buku_kas_batal_stok_masuk
  AFTER DELETE ON buku_kas
  FOR EACH ROW WHEN (OLD.inventory_batch_id IS NOT NULL)
  EXECUTE FUNCTION _trg_buku_kas_batal_stok_masuk();

-- Data 18 Des 2026: nota Sleting Koil 3 lusin @ Rp 60.000 (salah harga) yang baris kasnya
-- sudah dihapus sebelum perbaikan ini.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM inventory_batch WHERE id = '9c24d473-0af2-4d31-8d08-da65dbc904f5') THEN
    PERFORM batal_stok_masuk('9c24d473-0af2-4d31-8d08-da65dbc904f5', NULL, 'STX-001');
  END IF;
END $$;
