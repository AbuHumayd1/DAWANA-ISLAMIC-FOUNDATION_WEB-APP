"""Ranked Kahoot credits the camper leaderboard independently of house totals."""
from decimal import Decimal, ROUND_HALF_UP

MAX_CAMP_POINTS = 10


def freeze_kahoot_points(state, date):
    if (not state.get('counts_toward_leaderboard') or state.get('rehearsal')
            or state['phase'] != 'finished' or 'camper_points' in state
            or not state['bank'] or len(state['history']) != len(state['bank'])):
        return
    maximum = len(state['bank']) * (state['accuracy_points'] + state['speed_points'])
    awards = {}
    for camper, player in state.get('camper_players', {}).items():
        score = state['players'][player]['score']
        points = (Decimal(score) * MAX_CAMP_POINTS / maximum).quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP)
        if points > 0:
            awards[camper] = str(points)
    state['camper_points'] = {'date': date.isoformat(), 'awards': awards}
