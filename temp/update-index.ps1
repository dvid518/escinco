\ = 'C:\Users\david\Downloads\David\prog\escinco\index.html'
\ = Get-Content \ -Raw
\ = '<h1 class=" home-titular\>El dashboard que tu Excel no puede darte.</h1>'
\ = '<h1 class=\home-titular\><span class=\home-titular-texto\>El dashboard que tu Excel no puede darte.</span><span class=\home-titular-cursor\ aria-hidden=\true\></span></h1>'
\ = \ -replace [regex]::Escape(\), \
\ = '</p><div class=\home-acciones\>'
\ = '</p><div class=\home-titular-alternativos\ aria-hidden=\true\><span data-hero-mensaje>Descubre cuánto dinero tienes realmente.</span><span data-hero-mensaje>Todas tus inversiones. Una sola visión.</span><span data-hero-mensaje>Tu patrimonio, siempre bajo control.</span><span data-hero-mensaje>Entiende tu patrimonio en segundos.</span></div><div class=\home-acciones\>'
\ = \ -replace [regex]::Escape(\), \
Set-Content \ \
Write-Host \Done\
