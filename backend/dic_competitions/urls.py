from django.urls import path
from .views import BankView, EventsView, EventView, JoinView, PlayView, RosterView

official_patterns = [
    path('competitions/roster/', RosterView.as_view()),
    path('competitions/bank/', BankView.as_view()),
    path('competitions/events/', EventsView.as_view()),
    path('competitions/events/<uuid:pk>/', EventView.as_view()),
]
urlpatterns = [
    path('join/', JoinView.as_view()),
    path('play/<uuid:pk>/', PlayView.as_view()),
]
