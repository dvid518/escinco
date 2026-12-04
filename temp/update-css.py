import re
path = r'C:\Users\david\Downloads\David\prog\escinco\css\home.css'
content = open(path, 'r', encoding='utf-8').read()

# Add cursor and domain transition styles after .home-titular
old_titular = '''.home-titular {
    margin: 0;
    text-align: center;
    max-width: 18ch;
    font-size: clamp(28px, 5.4vw, 46px);
    font-weight: 700;
    line-height: 1.15;
    letter-spacing: -0.04em;
    color: var(--text);
}'''

new_titular = '''.home-titular {
    margin: 0;
    text-align: center;
    max-width: 18ch;
    font-size: clamp(28px, 5.4vw, 46px);
    font-weight: 700;
    line-height: 1.15;
    letter-spacing: -0.04em;
    color: var(--text);
    display: inline-flex;
    align-items: baseline;
    gap: 2px;
}

/* Cursor parpadeante */
.home-titular-cursor {
    display: inline-block;
    width: 2px;
    height: 1em;
    background-color: var(--text);
    vertical-align: text-bottom;
    opacity: 0;
    animation: home-cursor-blink 1.06s steps(1) infinite;
}

.home-titular-cursor--parpadea {
    opacity: 1;
}

@keyframes home-cursor-blink {
    0%, 50% { opacity: 1; }
    51%, 100% { opacity: 0; }
}

/* Transición suave del dominio en header */
#home-marca-nombre {
    transition: opacity 150ms ease-out;
}

/* Altura reservada para evitar CLS durante la animación */
.home-titular-texto {
    min-height: 1.15em;
    display: inline-block;
}

/* Mensajes alternativos solo para SEO - no se muestran visualmente */
.home-titular-alternativos {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
}'''

content = content.replace(old_titular, new_titular)

# Add reduced motion support at the end of the file (before responsive section)
old_reduced = '''@media (prefers-reduced-motion: reduce) {
    .home-marca-sufijo,
    .home-marca-desplazar {
        transition: none;
    }
}'''

new_reduced = '''@media (prefers-reduced-motion: reduce) {
    .home-marca-sufijo,
    .home-marca-desplazar {
        transition: none;
    }

    .home-titular-cursor {
        display: none;
    }

    .home-titular-texto {
        /* Primer mensaje estático, sin animación */
    }

    #home-marca-nombre {
        transition: none;
    }
}'''

content = content.replace(old_reduced, new_reduced)

open(path, 'w', encoding='utf-8').write(content)
print('Done')