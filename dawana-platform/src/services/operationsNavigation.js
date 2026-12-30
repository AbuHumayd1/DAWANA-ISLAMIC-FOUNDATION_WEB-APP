export const navigation = [
  { label: 'Camp Headcount', to: '/dic/operations/headcount', icon: 'users', campsite: true, permission: 'check_in' },
  { label: 'Timetables', to: '/dic/operations/timetables', icon: 'clipboard', permission: 'timetables' },
  { label: 'Night of Gratitude', to: '/dic/operations/gratitude', icon: 'file', permission: 'gratitude' },
  { label: 'Competition Centre', to: '/dic/operations/competitions', icon: 'activity', permission: 'competitions' },
  { label: 'Exams', to: '/dic/operations/exams', icon: 'clipboard', permission: 'exam_roster', campsite: true },
  { label: 'Camp Classes', to: '/dic/operations/classes', icon: 'users', permission: 'classes', campsite: true },
  { label: 'Announcements', to: '/dic/operations/announcements', icon: 'clipboard', permission: 'announcements', campsite: true },
  { label: 'Overview', to: '/dic/operations', icon: 'grid' },
  { label: 'Camp Check-in', to: '/dic/operations/check-in', icon: 'clipboard', campsite: true },
  { label: 'Finance', to: '/dic/operations/finance', icon: 'card', permission: 'finance', campsite: true },
  { label: 'Participant IDs & Cards', to: '/dic/operations/participant-ids', icon: 'card', anyPermission: ['ids','manage_ids'] },
  { label: 'Registrations', to: '/dic/operations/registrations', icon: 'clipboard' },
  { label: 'Camper Account Recovery', to: '/dic/operations/camper-account-recovery', icon: 'users', campsite: true, permission: 'camper_account_recovery' },
  { label: 'Participants', to: '/dic/operations/participants', icon: 'users' },
  { label: 'Payments', to: '/dic/operations/payments', icon: 'card', permission: 'finance' },
  { label: 'House allocation', to: '/dic/operations/houses', icon: 'home' },
  { label: 'Reports', to: '/dic/operations/reports', icon: 'file', permission: 'export_reports' },
  { label: 'Individual scoring', to: '/dic/operations/individual-scoring', icon: 'users', campsite: true, permission: 'scores' },
  { label: 'House scoring', to: '/dic/operations/scoring', icon: 'activity', campsite: true, permission: 'scores' },
  { label: 'Scoring history', to: '/dic/operations/scoring-history', icon: 'file', campsite: true, permission: 'scores' },
  { label: 'Feedback received', to: '/dic/operations/feedback', icon: 'clipboard', campsite: true, permission:'feedback' },
  { label: 'Welfare complaints', to: '/dic/operations/welfare', icon:'clipboard',campsite:true,permission:'welfare' },
  { label: 'Comprehensive reporting', to: '/dic/operations/reporting-hub', icon: 'file', campsite: true, permission:'export_reports' },
  { label: 'Registration overview', to: '/dic/operations/registration-overview', icon: 'grid', campsite: true },
  { label: 'Activity Log', to: '/dic/operations/activity', icon: 'activity', permission: 'audit' },
]

export function visibleOperationsNavigation(user) {
  return navigation.filter((item) => (!item.campsite || user.can_access_campsite)
    && (!item.permission || user.permissions[item.permission])
    && (!item.anyPermission || item.anyPermission.some(permission => user.permissions[permission])))
}

export const operationsNavigationGroups = [
  { label: 'Camp Overview', paths: ['', 'registration-overview'] },
  { label: 'Participants & Registration', paths: ['check-in', 'headcount', 'registrations', 'participants', 'camper-account-recovery', 'participant-ids', 'houses'] },
  { label: 'Camp Activities', paths: ['competitions', 'gratitude', 'exams', 'classes', 'timetables', 'announcements', 'individual-scoring', 'scoring', 'scoring-history', 'feedback','welfare'] },
  { label: 'Finance & Reports', paths: ['payments', 'finance', 'reports', 'reporting-hub'] },
  { label: 'Administration', paths: ['activity'] },
]

export function visibleOperationsGroups(user) {
  const allowed = new Map(visibleOperationsNavigation(user).map(item => [item.to, item]))
  return operationsNavigationGroups.map(group => ({ label: group.label,
    items: group.paths.map(path => allowed.get(`/dic/operations${path ? `/${path}` : ''}`)).filter(Boolean),
  })).filter(group => group.items.length)
}

