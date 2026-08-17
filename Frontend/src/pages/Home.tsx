import { useNavigate } from 'react-router-dom';
import { DocumentTextIcon, ChartBarIcon, UsersIcon, Cog6ToothIcon } from '@heroicons/react/24/outline';
import clinicLogo from '../../assets/shri-ram-physio-clinic-logo.jpg';

const Home = () => {
  const navigate = useNavigate();

  const hubs = [
    {
      title: 'Patients & Attendance',
      icon: UsersIcon,
      description: 'Manage daily attendance, track treatment sessions, and browse full patient records.',
      features: ['Attendance & Schedule', 'Patient Records'],
      path: '/today',
      color: 'from-indigo-500 to-purple-600',
      textColor: 'text-indigo-600',
      bgLight: 'bg-indigo-50/60',
      border: 'border-indigo-100',
    },
    {
      title: 'Billing & Invoicing',
      icon: DocumentTextIcon,
      description: 'Generate new patient invoices, manage payment receipts, and customize your clinic billing layout.',
      features: ['Generator', 'Customizer'],
      path: '/invoice-generator',
      color: 'from-blue-500 to-indigo-600',
      textColor: 'text-blue-600',
      bgLight: 'bg-blue-50/60',
      border: 'border-blue-100',
    },
    {
      title: 'Clinic Management',
      icon: ChartBarIcon,
      description: 'Track clinic revenue, analyze treatment completion and pain relief reports, and monitor finances.',
      features: ['Finances', 'Reports'],
      path: '/finances',
      color: 'from-emerald-500 to-teal-600',
      textColor: 'text-teal-600',
      bgLight: 'bg-teal-50/60',
      border: 'border-teal-100',
    },
    {
      title: 'Configuration',
      icon: Cog6ToothIcon,
      description: 'Configure application settings, cloud sync, database management, and clinical presets.',
      features: ['App Settings', 'Presets'],
      path: '/settings',
      color: 'from-slate-600 to-slate-800',
      textColor: 'text-slate-600',
      bgLight: 'bg-slate-50/60',
      border: 'border-slate-200',
    }
  ];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 animate-in fade-in zoom-in-95 duration-500">
      
      {/* Professional Clinic Header */}
      <header className="bg-white rounded-2xl sm:rounded-3xl shadow-xs border border-slate-200/80 p-6 sm:p-8 mb-8">
        <div className="flex items-center gap-5 sm:gap-6">
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl border border-slate-200/90 bg-white flex items-center justify-center p-1.5 shrink-0 shadow-xs ring-1 ring-slate-100">
            <img
              src={clinicLogo}
              alt="Shree Ram Physiotherapy Logo"
              className="w-full h-full object-contain rounded-xl"
            />
          </div>
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight mb-1">
              Shree Ram Physiotherapy & Rehabilitation Centre
            </h1>
            <p className="text-slate-500 text-sm sm:text-base font-medium">
              Clinic Management & Invoicing System
            </p>
          </div>
        </div>
      </header>

      {/* Main Hub Grid */}
      <main className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {hubs.map((hub) => {
          const Icon = hub.icon;
          return (
            <div
              key={hub.path}
              onClick={() => navigate(hub.path)}
              className="relative bg-white rounded-2xl sm:rounded-3xl shadow-xs hover:shadow-md hover:border-slate-300 transition-all duration-200 cursor-pointer group border border-slate-200/80 overflow-hidden flex flex-col"
            >
              <div className="p-6 flex-1 flex flex-col relative z-10">
                <div className="flex items-start justify-between mb-4">
                  <div className={`w-12 h-12 rounded-2xl ${hub.bgLight} ${hub.border} border flex items-center justify-center`}>
                    <Icon className={`w-6 h-6 ${hub.textColor}`} strokeWidth={1.5} />
                  </div>
                  <div className="w-9 h-9 rounded-full bg-slate-50 border border-slate-200/60 flex items-center justify-center text-slate-400 group-hover:text-indigo-600 group-hover:bg-indigo-50 group-hover:border-indigo-100 transition-all duration-200">
                    <svg className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M9 5l7 7-7 7" />
                    </svg>
                  </div>
                </div>
                
                <h2 className="text-xl font-semibold text-slate-900 mb-2 tracking-tight">
                  {hub.title}
                </h2>
                
                <p className="text-slate-500 text-sm mb-5 flex-1 font-medium leading-relaxed">
                  {hub.description}
                </p>
                
                {/* Feature Pills */}
                <div className="flex flex-wrap gap-2 mt-auto">
                  {hub.features.map(feature => (
                    <span key={feature} className="px-3 py-1 bg-slate-50 border border-slate-200/70 text-slate-600 text-xs font-medium rounded-lg">
                      {feature}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </main>
    </div>
  );
};

export default Home;
