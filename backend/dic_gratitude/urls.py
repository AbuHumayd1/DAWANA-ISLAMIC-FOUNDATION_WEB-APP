from django.urls import path
from .views import CamperEntries,CamperEntry,CamperAsset,OwnerEntries,OwnerEntry,OwnerAsset
urlpatterns=[
 path('participant/gratitude/',CamperEntries.as_view()),
 path('participant/gratitude/<uuid:entry_id>/',CamperEntry.as_view()),
 path('participant/gratitude/<uuid:entry_id>/files/<uuid:asset_id>/',CamperAsset.as_view()),
 path('operations/gratitude/',OwnerEntries.as_view()),
 path('operations/gratitude/<uuid:entry_id>/',OwnerEntry.as_view()),
 path('operations/gratitude/<uuid:entry_id>/files/<uuid:asset_id>/',OwnerAsset.as_view()),
]
