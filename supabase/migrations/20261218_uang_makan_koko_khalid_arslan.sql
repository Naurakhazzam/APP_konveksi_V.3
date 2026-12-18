-- 18 Des 2026: koreksi komponen HPP "Makan" (overhead) atas permintaan user.
--   Kategori Koko (semua model) : 2.000 / pcs  (sebelumnya 1.500; Jubah Mumtaz & Utsman 0)
--   Khalid (Koko Set)           : 2.500 / pcs  (sebelumnya 2.000)
--   Celana Arslan (Celana Dril) : 1.000 / pcs  (sebelumnya 750)
-- Catatan: Google Sheet HPP masih memuat angka lama; sheet perlu disamakan manual.

CREATE TABLE IF NOT EXISTS hpp_item_makan_backup_20261218 AS
SELECT hi.*
FROM hpp_item hi
JOIN hpp_komponen k ON k.id = hi.komponen_id AND k.nama = 'Makan';

WITH target AS (
  SELECT p.id AS produk_id,
         CASE
           WHEN kp.nama = 'Koko'          THEN 2000
           WHEN m.nama  = 'Khalid'        THEN 2500
           WHEN m.nama  = 'Celana Arslan' THEN 1000
         END AS tarif
  FROM produk p
  JOIN model_produk m ON m.id = p.model_id
  LEFT JOIN kategori_produk kp ON kp.id = m.kategori_id
  WHERE kp.nama = 'Koko' OR m.nama IN ('Khalid', 'Celana Arslan')
)
UPDATE hpp_item hi
SET harga_satuan = t.tarif
FROM target t, hpp_komponen k
WHERE hi.produk_id = t.produk_id
  AND k.id = hi.komponen_id
  AND k.nama = 'Makan'
  AND hi.harga_satuan IS DISTINCT FROM t.tarif;
