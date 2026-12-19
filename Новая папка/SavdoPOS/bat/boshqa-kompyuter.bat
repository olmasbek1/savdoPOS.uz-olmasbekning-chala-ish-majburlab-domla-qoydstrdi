@echo off
chcp 65001 >nul
rem Boshqa kompyuterlarda ishlatiladi: server o'rnatilmaydi, faqat brauzer ochiladi.
rem Quyidagi manzilni asosiy kompyuterdagi "savdopos-manzil.txt" faylidan oling.
set "MANZIL=http://192.168.1.25:8787"
start "" "%MANZIL%"
