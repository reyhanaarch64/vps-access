// ganti args jadi '--scope=full' kalau mau akses seluruh /, lalu jalankan: npm run up
module.exports = {
  apps: [{
    name: 'vpsacces',
    script: 'index.js',
    cwd: '/root/vpsAcces',
    args: '--scope=full',
    max_memory_restart: '250M',
    autorestart: true
  }]
};
