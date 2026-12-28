from django.urls import path
from .views import BankView, EventsView, EventView, JudgeDesk, JudgeLogin, JudgeLogout, QuranResultsExport, SharedJudgeJoin, JoinView, PlayView, RosterView, VoiceRehearsalView
from dic.operations_api import operations_csrf
from .voice_mic import HostVoiceMicView, ParticipantVoiceMicView

official_patterns = [
    path('competitions/roster/', RosterView.as_view()),
    path('competitions/voice-rehearsal/', VoiceRehearsalView.as_view()),
    path('competitions/bank/', BankView.as_view()),
    path('competitions/events/', EventsView.as_view()),
    path('competitions/events/<uuid:pk>/', EventView.as_view()),
    path('competitions/events/<uuid:pk>/results/', QuranResultsExport.as_view()),
    path('competitions/events/<uuid:pk>/voice-mic/', HostVoiceMicView.as_view()),
]
urlpatterns = [
    path('judges/csrf/', operations_csrf),
    path('judges/logout/', JudgeLogout.as_view()),
    path('judges/<uuid:pk>/join/', SharedJudgeJoin.as_view()),
    path('judges/<uuid:pk>/login/', JudgeLogin.as_view()),
    path('judges/<uuid:pk>/', JudgeDesk.as_view()),
    path('join/', JoinView.as_view()),
    path('play/<uuid:pk>/', PlayView.as_view()),
    path('voice-mic/<uuid:pk>/', ParticipantVoiceMicView.as_view()),
]
