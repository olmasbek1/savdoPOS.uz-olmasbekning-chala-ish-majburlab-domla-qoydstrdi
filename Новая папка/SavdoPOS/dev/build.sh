#!/bin/bash
# Dizaynni (frontend/assets/app.css) qayta yig'ish. Faqat dizaynni o'zgartirmoqchi bo'lsangiz kerak.
# Bir marta:  npm i tailwindcss@3.4.17 @tailwindcss/forms @tailwindcss/container-queries
# Keyin loyiha papkasida:  bash dev/build.sh
cd "$(dirname "$0")/.."
cat dev/tailwind-base.css dev/skin.css > dev/.input.css
npx tailwindcss -c dev/tailwind.config.js -i dev/.input.css -o frontend/assets/app.css --minify
rm -f dev/.input.css
