"""Quarters of Ulaanbaatar that people name and OSM has no place=* object for.

«13-р хороолол», «Сансар», «Толгойт» are where people say they live or are going, but OSM
carries them only in the names of things inside them: bus stops («10-р хороолол», «Сансар
/тунель/», «Толгойт-1»), and shop and pharmacy branches named after the quarter they serve
(«Номин ХМ 13-р хороолол», «Монос 13-р хороолол»). Each quarter below cites the OSM nodes that
place it; its point is their mean. Nothing is placed by hand.

A quarter is written only while every cited node still exists and still carries the quarter's
name (`token`, compared case-insensitively), and all of them lie within SPREAD_M of their mean;
otherwise it is left out and the build report says why. The id is the first cited node's, so a
link to the quarter stays valid while that node does.

Not here, because OSM gives no such evidence: «Нүхт» (only a seasonal stream and the
«Нүхт N» streets of a ger district several km apart), «Хөгнө хаан», «Офицерын ордон» (a building).
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Quarter:
    name: str
    #: Part of the name every cited node must contain (lower case).
    token: str
    #: OSM node ids, without the «n».
    nodes: tuple[int, ...]
    #: Other spellings people search by (Place.alt).
    alt: tuple[str, ...] = ()


# The cited nodes all lie within this distance of their mean.
SPREAD_M = 1500.0

QUARTERS: tuple[Quarter, ...] = (
    # Bus terminal «3,4-р Хорооллын Эцэс» (both platforms).
    Quarter("3, 4-р хороолол", "3,4-р хороол", (2321375415, 11063192121), ("3-р хороолол", "4-р хороолол")),
    # Bus stop «6-Р ХОРООЛОЛ».
    Quarter("6-р хороолол", "6-р хороолол", (3891868547,)),
    # Bus stops «10-р хороолол» (both directions).
    Quarter("10-р хороолол", "10-р хороолол", (2322020723, 5415815309)),
    # Bus stops «11-р хорооллын» (both directions).
    Quarter("11-р хороолол", "11-р хорооллын", (2530405137, 13923119662)),
    # Supermarket «Номин ХМ 13-р хороолол», pharmacy «Монос 13-р хороолол».
    Quarter("13-р хороолол", "13-р хороолол", (4417419295, 8302214218)),
    # Bus stops «16-р хорооллын автобусны буудал» (both), pharmacy «Монос 16-р хороолол».
    Quarter("16-р хороолол", "16-р хороол", (3903976098, 2293177128, 8302208124)),
    # Pharmacy «Тавин Ус эмийн сан 19-р хороолол салбар».
    Quarter("19-р хороолол", "19-р хороолол", (2293719530,)),
    # Bus stops «21-р хороолол автобусны зогсоол», «21-р хороололын буудал», pharmacy «Ази Фарм 21-р хороолол».
    Quarter("21-р хороолол", "21-р хороол", (3913758290, 3809499619, 8307799996)),
    # Bus stops «Сансар /тунель/», «Сансарын үйлчилгээний төв» (both), «Сансар ШТС» (both).
    Quarter("Сансар", "сансар", (9214300536, 3910449619, 2531768743, 1268520201, 2531768543)),
    # Bus stops «Толгойт-1» (both directions) and the terminal «Толгойтын эцэс».
    Quarter("Толгойт", "толгойт", (13960622458, 13960622460, 3215814791)),
    # Bus stops «Дэнжийн 1000-ын 2-р/3-р/4-р зогсоол» along the quarter's main street.
    Quarter("Дэнжийн мянга", "дэнжийн 1000", (3912753617, 3910440583, 3910450060), ("Дэнжийн 1000",)),
    # Bus stops «Бэлх-1», «Бэлх-2», «Бэлх-3», «Бэлх зах».
    Quarter("Бэлх", "бэлх", (3910843482, 3910833840, 3910848077, 4354092192)),
    # Bus stops «100 айл» (both directions).
    Quarter("100 айл", "100 айл", (2531768762, 3804478923)),
    # Bus stops «120 мянгат» (both directions).
    Quarter("120 мянгат", "120 мянгат", (1193607646, 4845834522)),
    # Bus stops «Амгалан» (both directions).
    Quarter("Амгалан", "амгалан", (3891836698, 3891841223)),
)

EVIDENCE_NODE_IDS: frozenset[int] = frozenset(n for q in QUARTERS for n in q.nodes)
