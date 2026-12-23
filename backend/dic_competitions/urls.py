from django.urls import path
from .views import BankView, EventsView, EventView, JudgeDesk, JudgeLogin, JudgeLogout, JoinView, PlayView, RosterView, VoiceRehearsalView
from dic.operations_api import operations_csrf

official_patterns = [
    path('competitions/roster/', RosterView.as_view()),
    path('competitions/voice-rehearsal/', VoiceRehearsalView.as_view()),
    path('competitions/bank/', BankView.as_view()),
    path('competitions/events/', EventsView.as_view()),
    path('competitions/events/<uuid:pk>/', EventView.as_view()),
]
urlpatterns = [
    path('judges/csrf/', operations_csrf),
    path('judges/logout/', JudgeLogout.as_view()),
    path('judges/<uuid:pk>/login/', JudgeLogin.as_view()),
    path('judges/<uuid:pk>/', JudgeDesk.as_view()),
    path('join/', JoinView.as_view()),
    path('play/<uuid:pk>/', PlayView.as_view()),
]
