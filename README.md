# VPS panel

Panel administrasi VPS pribadi berbasis Node.js/Express dengan file manager, terminal interaktif, dan process manager. Nama panel otomatis mengikuti hostname VPS.

## Runtime

- Node.js 18 atau lebih baru.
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
