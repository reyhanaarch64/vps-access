# VPS panel

Panel administrasi VPS pribadi berbasis Node.js/Express dengan file manager, terminal interaktif, process manager, dan Copilot.

## Runtime

- Node.js 20.19+ atau 22.12+.
- Linux dengan `/proc` aktif.
- `node-pty` membutuhkan toolchain native saat instalasi (`python3`, `make`, dan compiler C/C++).
- Mode `--scope=root` membutuhkan `bubblewrap` (`bwrap`).

Contoh Debian/Ubuntu:

```bash
apt-get update
apt-get install -y python3 make g++ bubblewrap
npm install
```

Pastikan `token.txt` berisi token yang cukup panjang, lalu jalankan:

```bash
npm start -- --scope=root
```

PM2 tetap memakai konfigurasi `ecosystem.config.js`. Jalankan `npm run up` setelah dependency terpasang.

## Scope

`--scope=root` membatasi operasi file manager ke `/root`. Terminal interaktif menggunakan `bubblewrap`: filesystem host dipasang read-only, `/root` dipasang writable, `/proc` tetap tersedia agar utilitas TUI seperti `top` dapat berjalan, dan Linux capabilities dijatuhkan. Command dan file di luar `/root` dapat dibaca/dijalankan sesuai permission OS, tetapi filesystem host di luar `/root` dipasang read-only.

`--scope=full` menjalankan shell tanpa sandbox filesystem tambahan dan memberi akses penuh sesuai UID/capabilities proses backend.

Process manager membaca proses host melalui `/proc`, termasuk proses terminal web. CPU dihitung dari delta CPU time antar-sampling; RAM menggunakan RSS per proses dan MemAvailable untuk ringkasan host. Aksi penghentian memakai `SIGTERM` atau `SIGKILL`; kernel tetap menerapkan permission proses Node yang menjalankan panel. PID 1, proses panel, dan seluruh ancestor proses panel dilindungi. Identitas proses divalidasi memakai start time untuk mengurangi risiko PID reuse.

## Terminal

Frontend menggunakan xterm.js dan FitAddon melalui CDN. Backend menggunakan `node-pty` dan WebSocket pada port HTTP yang sama (`0.0.0.0:9900`); HTTP dan port NAT forwarding tetap seperti konfigurasi sebelumnya. Ticket WebSocket bersifat sekali pakai, terikat ke IP koneksi, dan kedaluwarsa setelah 30 detik. Token Bearer utama tidak dikirim melalui URL WebSocket.

Jika CDN tidak dapat dijangkau dari browser, library xterm.js tidak akan termuat. Jika mode `/root` gagal membuat shell, pastikan `bwrap` tersedia dan namespace PID/mount diizinkan oleh kernel/provider VPS.

Backend memakai CommonJS tanpa langkah build. `index.js` menjadi composition root; konfigurasi, middleware autentikasi, utilitas filesystem, route per fitur, job service, terminal WebSocket, serta route dan tool Copilot dipisahkan ke modul `server/`. `copilot.js` menghubungkan layanan Copilot dengan aplikasi. Route menerima dependency yang diperlukan dari root sehingga batas antarfitur dan titik pengujian lebih jelas.

## Copilot

Tab Copilot dan tombol robot di editor menggunakan GitHub Copilot SDK. Login dilakukan dari tab Copilot melalui alur OAuth device-code: buka halaman GitHub yang ditampilkan dan masukkan kode verifikasi. Login disimpan pada home Copilot khusus panel di `~/.vpsacc-copilot`; login CLI terpisah di `~/.copilot` tidak otomatis digunakan. Jika VPS tidak menyediakan system keychain, panel meminta persetujuan sebelum menyimpan token tanpa enkripsi di `config.json`; folder home panel dibatasi ke permission `0700`. Pemakaian menggunakan kuota dan hak akses akun Copilot yang ditautkan, termasuk batas akun Free bila digunakan.

Pengaturan Copilot menyediakan bahasa jawaban, tingkat detail, dan prompt tambahan yang berlaku untuk semua chat. Perubahan diterapkan pada giliran berikutnya dan tidak dapat disimpan saat masih ada chat yang berjalan. Instruksi khusus tidak mengubah batas scope filesystem atau kewajiban persetujuan command.

Konektor MCP dapat ditambahkan dari tombol **+** di composer chat. Daftar konektor hanya menampilkan nama; detail konektor terpisah untuk mengubah URL dan header, melihat tools, mengatur izin, atau menghapusnya. Saat mengedit header, nilai kosong mempertahankan rahasia tersimpan, nilai baru menggantinya, dan aksi **Hapus** menghapusnya secara eksplisit. Saat ini hanya endpoint remote HTTP/HTTPS yang URL-nya berakhir dengan `/mcp`; konfigurasi OAuth browser belum didukung. Header autentikasi opsional tersimpan di `panel-chats.json` tanpa enkripsi dengan permission file `0600`, dan nilainya tidak dikirim kembali ke UI.

Setiap tool MCP memerlukan persetujuan secara default. **Izinkan sekali** berlaku hanya untuk satu pemanggilan; **Izinkan & jangan tanya lagi** menyimpan izin untuk tool yang sama, tetapi panggilan berikutnya dilewati hanya jika runtime secara eksplisit menandainya `readOnly === true`. Aksi bulk **Izinkan semua panggilan read-only** mengikuti batas yang sama. Pemanggilan mutating atau yang sifatnya tidak diketahui tetap meminta persetujuan. Perubahan konfigurasi MCP memutus sesi chat yang idle dan diterapkan saat sesi dibuat kembali.

File yang dikelola tool Copilot langsung berubah di disk dalam scope panel. Sebaliknya, hasil dari Copilot di editor dikirim bertahap ke buffer editor dan belum tersimpan sampai tombol **Simpan** ditekan. Command inspeksi tertentu tersedia tanpa konfirmasi; command shell lainnya menampilkan command dan output, lalu harus disetujui di UI sebelum dijalankan. Command berjalan dengan permission proses panel: mode `/root` menggunakan `bubblewrap`, sedangkan `--scope=full` tidak memakai sandbox filesystem tambahan.

Di editor, mode **Patch per blok** menjadi pilihan default: perubahan diterapkan segera setelah tiap patch valid diterima, hanya pada teks yang cocok unik, lalu editor menyorot dan menggulir ke lokasi perubahan. Patch yang teks acuannya tidak ditemukan atau tidak unik dilewati dan dilaporkan. Pilih **Tulis ulang kode penuh** jika memang ingin Copilot menghasilkan isi seluruh file. Kedua mode hanya mengubah buffer; simpan file secara manual setelah memeriksa hasilnya.
