"""Los textos del buscador, sin repetir."""

from __future__ import annotations

import re


class SearchText:
    """Normalización de nombres del buscador (config `search.text`; el juego aplica la misma en
    src/ui/searchWorker.ts): minúsculas sin tildes ni signos, números en palabras o romanos como
    cifras ("diez" → "10", "xiv" → "14"), ordinales sin terminación ("1ro" → "1") y abreviaturas
    expandidas ("av" → "avenida"). Aquí sirve para agrupar tramos y deduplicar nombres."""

    def __init__(self, tc: dict) -> None:
        self.symbols = tc["symbols"]
        self.words = {**tc["numbers"], **tc["romans"]}
        self.ordinal = re.compile(rf"^(\d+)(?:{'|'.join(tc['ordinalSuffixes'])})$")
        self.abbreviations = tc["abbreviations"]
        self.types = set(tc["streetTypes"])
        self.codes = set(tc["codeTokens"])

    def tokens(self, text: str) -> list[str]:
        import unicodedata

        for symbol, word in self.symbols.items():
            # Con palabra vacía el signo se borra sin cortar ("McDonald's" = "mcdonalds").
            text = text.replace(symbol, f" {word} " if word else "")
        plain = "".join(c for c in unicodedata.normalize("NFD", text.lower()) if not unicodedata.combining(c))
        out: list[str] = []
        for tok in re.sub(r"[^0-9a-z]+", " ", plain).split():
            tok = self.words.get(tok, tok)
            m = self.ordinal.match(tok)
            tok = m.group(1) if m else tok
            out.extend(self.abbreviations.get(tok, tok).split())
        return out

    def plain(self, text: str) -> str:
        return " ".join(self.tokens(text))

    def street_key(self, name: str) -> str:
        """Clave para juntar los tramos de una calle: sin el tipo de vía ("Boulevard 9 de Octubre" y
        "9 de Octubre" son la misma), salvo que el resto sea un código de la nomenclatura ("Calle 5
        NO" y "Avenida 5 NO" son calles distintas que se cruzan)."""
        toks = self.tokens(name)
        k = 0
        while k < len(toks) - 1 and toks[k] in self.types:
            k += 1
        core = toks[k:]
        code = all(t.isdigit() or len(t) == 1 or t in self.codes or re.fullmatch(r"\d+[a-z]", t) for t in core)
        return " ".join(toks if code else core)
