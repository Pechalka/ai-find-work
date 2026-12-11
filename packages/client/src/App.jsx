import { NavLink, Route, Routes } from 'react-router-dom';
import ChatPage from './pages/ChatPage';
import SettingsPage from './pages/SettingsPage';

const App = () => {
  return (
    <div>
      <nav className='navbar is-dark' role='navigation' aria-label='main navigation'>
        <div className='container'>
          <div className='navbar-menu is-active'>
            <div className='navbar-start'>
              <NavLink to='/' end className='navbar-item'>
                Chat
              </NavLink>
              <NavLink to='/settings' className='navbar-item'>
                Settings
              </NavLink>
            </div>
          </div>
        </div>
      </nav>

      <div className='container'>
        <Routes>
          <Route path='/' element={<ChatPage />} />
          <Route path='/settings' element={<SettingsPage />} />
        </Routes>
      </div>
    </div>
  );
};

export default App;

