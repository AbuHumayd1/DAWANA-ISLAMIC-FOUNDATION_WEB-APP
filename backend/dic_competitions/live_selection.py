"""Least-used Kahoot allocation without changing persisted live decks."""
from collections import Counter, defaultdict



def presented(state, fallback):
    bank = state.get('bank', [])
    index = state.get('index', -1)
    ids = {q['id'] for q in bank[:max(0, index + 1)]}
    ids.update(row.get('question') for row in state.get('history', []) if isinstance(row, dict))
    ids.discard(None)
    if not ids and state.get('phase') == 'finished' and state.get('history'):
        ids.update(q['id'] for q in bank)
    timestamps = state.get('question_presentations', {})
    return {i: timestamps.get(str(i), fallback) for i in ids}


def usage(states, exclude_event=None):
    counts, last = Counter(), {}
    active = set()
    for event_id, state, created_at in states:
        if state.get('rehearsal'):
            continue
        for i, (n, when) in journal(state, created_at).items():
            key = int(i) if i.isdecimal() else i
            counts[key] += n
            last[key] = max(last.get(key, 0), when)
        if event_id != exclude_event and state.get('phase') != 'finished':
            active.update(q['id'] for q in state.get('bank', []))
    return counts, active, last


def journal(state, fallback):
    archive = {str(i): (n, when) for i, (n, when) in state.get('question_usage_archive', {}).items()}
    for i, when in presented(state, fallback).items():
        count, previous = archive.get(str(i), (0, 0))
        archive[str(i)] = (count + 1, max(previous, when))
    return archive


def select(pool, count, counts, active, allow_reuse, rng, last=None):
    tiers = defaultdict(list)
    for question in pool:
        key = question['id']
        frequency = counts.get(key, 0)
        if key not in active and (allow_reuse or frequency == 0):
            tiers[(frequency, (last or {}).get(key, 0))].append(question)
    result = []
    for frequency in sorted(tiers):
        candidates = tiers[frequency]
        rng.shuffle(candidates)
        result.extend(candidates[:count-len(result)])
        if len(result) == count:
            break
    rng.shuffle(result)
    return result

TOPICS = ('quran', 'fiqh', 'seerah', 'aqeedah', 'hadith', 'akhlaaq', 'adhkaar', 'camp')
def topic_key(value):
    label = ''.join(ch for ch in value.casefold() if ch.isalpha())
    return {
        'quran': 'quran', 'qurān': 'quran', 'quranandtafsir': 'quran',
        'fiqh': 'fiqh', 'seerah': 'seerah', 'sirah': 'seerah', 'sīrah': 'seerah',
        'aqeedah': 'aqeedah', 'aqidah': 'aqeedah', 'aqīdah': 'aqeedah',
        'hadith': 'hadith', 'hadeeth': 'hadith', 'hadīth': 'hadith',
        'akhlaq': 'akhlaaq', 'akhlaaq': 'akhlaaq', 'akhlaqandmanners': 'akhlaaq',
        'adhkar': 'adhkaar', 'adhkaar': 'adhkaar',
        'camp': 'camp', 'campchallenge': 'camp', 'campgeneralknowledge': 'camp', 'diccamp': 'camp',
    }.get(label, '')


def balanced(pool, count, counts, active, allow_reuse, rng, last=None):
    # Reserve unseen questions first; balance the individual topics among each
    # usage tier. Never duplicate an ID or take a question reserved elsewhere.
    groups = {topic: select([q for q in pool if topic_key(q.get('subject', '')) == topic],
                            count, counts, active, allow_reuse, rng, last) for topic in TOPICS}
    for rows in groups.values():
        rows.sort(key=lambda q: (counts.get(q['id'], 0), (last or {}).get(q['id'], 0)))
    result, topic_counts = [], Counter()
    while len(result) < count:
        available = [topic for topic, rows in groups.items() if rows]
        if not available:
            break
        rng.shuffle(available)
        topic = min(available, key=lambda t: (counts.get(groups[t][0]['id'], 0), topic_counts[t],
                                             (last or {}).get(groups[t][0]['id'], 0)))
        result.append(groups[topic].pop(0))
        topic_counts[topic] += 1
    rng.shuffle(result)
    return result
