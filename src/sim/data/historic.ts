// "Earth 1939" historic scenario data: the world on the eve of the Second
// World War, approximated from modern Natural Earth country polygons (public
// domain) grouped into the sovereign states, dominions and colonial
// federations of September 1939, plus a few longitude/latitude cuts for
// borders that differ from today (interwar Poland, Manchukuo, occupied China,
// Tibet). Cities are real; their positions snap to the nearest province.

export interface HistoricPower {
  code: string;
  name: string;
  adjective: string;
  /** Map colour (hex); omitted colours are assigned automatically. */
  color?: string;
  /** Real cities, capital first: [name, longitude, latitude]. */
  cities: [string, number, number][];
}

export const HISTORIC_POWERS: HistoricPower[] = [
  // Europe
  { code: 'GBR', name: 'United Kingdom', adjective: 'British', color: '#c0504d', cities: [['London', -0.13, 51.5], ['Glasgow', -4.25, 55.86], ['Manchester', -2.24, 53.48], ['Singapore', 103.8, 1.35], ['Jerusalem', 35.2, 31.77], ['Kuala Lumpur', 101.69, 3.14], ['Georgetown', -58.15, 6.8], ['Kuwait', 47.98, 29.37]] },
  { code: 'IRL', name: 'Ireland', adjective: 'Irish', color: '#4f9a5a', cities: [['Dublin', -6.26, 53.35]] },
  { code: 'FRA', name: 'France', adjective: 'French', color: '#4a6fb5', cities: [['Paris', 2.35, 48.86], ['Lyon', 4.84, 45.76], ['Marseille', 5.37, 43.3], ['Bordeaux', -0.58, 44.84], ['Algiers', 3.06, 36.75], ['Casablanca', -7.59, 33.57], ['Tunis', 10.18, 36.81], ['Damascus', 36.29, 33.51], ['Antananarivo', 47.52, -18.88], ['Oran', -0.64, 35.7]] },
  { code: 'ESP', name: 'Spain', adjective: 'Spanish', color: '#d9a640', cities: [['Madrid', -3.7, 40.42], ['Barcelona', 2.17, 41.39], ['Seville', -5.98, 37.39], ['Bilbao', -2.93, 43.26]] },
  { code: 'POR', name: 'Portugal', adjective: 'Portuguese', color: '#3f8f7a', cities: [['Lisbon', -9.14, 38.72], ['Porto', -8.61, 41.15]] },
  { code: 'BEL', name: 'Belgium', adjective: 'Belgian', cities: [['Brussels', 4.35, 50.85]] },
  { code: 'NED', name: 'Netherlands', adjective: 'Dutch', color: '#e08a3c', cities: [['Amsterdam', 4.9, 52.37], ['Paramaribo', -55.2, 5.85]] },
  { code: 'SUI', name: 'Switzerland', adjective: 'Swiss', cities: [['Bern', 7.45, 46.95]] },
  { code: 'GER', name: 'Germany', adjective: 'German', color: '#6b6b6b', cities: [['Berlin', 13.4, 52.52], ['Hamburg', 9.99, 53.55], ['Munich', 11.58, 48.14], ['Cologne', 6.96, 50.94], ['Vienna', 16.37, 48.21], ['Prague', 14.42, 50.08], ['Königsberg', 20.51, 54.71], ['Breslau', 17.04, 51.11], ['Leipzig', 12.37, 51.34]] },
  { code: 'ITA', name: 'Italy', adjective: 'Italian', color: '#5c9a4a', cities: [['Rome', 12.5, 41.9], ['Milan', 9.19, 45.46], ['Naples', 14.27, 40.85], ['Turin', 7.69, 45.07], ['Tripoli', 13.18, 32.89], ['Benghazi', 20.07, 32.12], ['Tirana', 19.82, 41.33], ['Palermo', 13.36, 38.12]] },
  { code: 'POL', name: 'Poland', adjective: 'Polish', color: '#c98bb0', cities: [['Warsaw', 21.01, 52.23], ['Kraków', 19.94, 50.06], ['Lwów', 24.03, 49.84], ['Wilno', 25.28, 54.69], ['Poznań', 16.93, 52.41], ['Danzig', 18.65, 54.35]] },
  { code: 'SVK', name: 'Slovakia', adjective: 'Slovak', cities: [['Bratislava', 17.11, 48.15]] },
  { code: 'HUN', name: 'Hungary', adjective: 'Hungarian', color: '#8f7a4a', cities: [['Budapest', 19.04, 47.5], ['Debrecen', 21.63, 47.53]] },
  { code: 'ROM', name: 'Romania', adjective: 'Romanian', color: '#c9b84a', cities: [['Bucharest', 26.1, 44.43], ['Cluj', 23.6, 46.77], ['Chișinău', 28.86, 47.01], ['Iași', 27.59, 47.16]] },
  { code: 'BUL', name: 'Bulgaria', adjective: 'Bulgarian', cities: [['Sofia', 23.32, 42.7], ['Varna', 27.91, 43.21]] },
  { code: 'YUG', name: 'Yugoslavia', adjective: 'Yugoslav', color: '#7a5ca8', cities: [['Belgrade', 20.46, 44.79], ['Zagreb', 15.98, 45.81], ['Sarajevo', 18.41, 43.86], ['Skopje', 21.43, 42.0], ['Ljubljana', 14.51, 46.06]] },
  { code: 'GRE', name: 'Greece', adjective: 'Greek', color: '#5aa0c8', cities: [['Athens', 23.73, 37.98], ['Thessaloniki', 22.94, 40.64]] },
  { code: 'TUR', name: 'Turkey', adjective: 'Turkish', color: '#b5644a', cities: [['Ankara', 32.86, 39.93], ['Istanbul', 28.98, 41.01], ['Izmir', 27.14, 38.42], ['Erzurum', 41.27, 39.9], ['Adana', 35.32, 37.0]] },
  { code: 'DEN', name: 'Denmark', adjective: 'Danish', cities: [['Copenhagen', 12.57, 55.68], ['Reykjavík', -21.94, 64.15], ['Nuuk', -51.72, 64.18]] },
  { code: 'NOR', name: 'Norway', adjective: 'Norwegian', cities: [['Oslo', 10.75, 59.91], ['Bergen', 5.32, 60.39], ['Trondheim', 10.4, 63.43], ['Narvik', 17.43, 68.44]] },
  { code: 'SWE', name: 'Sweden', adjective: 'Swedish', color: '#5a86b8', cities: [['Stockholm', 18.07, 59.33], ['Gothenburg', 11.97, 57.71], ['Luleå', 22.15, 65.58]] },
  { code: 'FIN', name: 'Finland', adjective: 'Finnish', cities: [['Helsinki', 24.94, 60.17], ['Viipuri', 28.75, 60.71], ['Oulu', 25.47, 65.01]] },
  { code: 'EST', name: 'Estonia', adjective: 'Estonian', cities: [['Tallinn', 24.75, 59.44]] },
  { code: 'LAT', name: 'Latvia', adjective: 'Latvian', cities: [['Riga', 24.11, 56.95]] },
  { code: 'LIT', name: 'Lithuania', adjective: 'Lithuanian', cities: [['Kaunas', 23.9, 54.9]] },
  { code: 'SOV', name: 'Soviet Union', adjective: 'Soviet', color: '#9e3a32', cities: [['Moscow', 37.62, 55.76], ['Leningrad', 30.32, 59.94], ['Kiev', 30.52, 50.45], ['Stalingrad', 44.52, 48.71], ['Kharkov', 36.23, 49.99], ['Minsk', 27.56, 53.9], ['Gorky', 44.0, 56.33], ['Sverdlovsk', 60.6, 56.84], ['Novosibirsk', 82.92, 55.03], ['Baku', 49.87, 40.41], ['Tashkent', 69.24, 41.3], ['Tbilisi', 44.79, 41.72], ['Odessa', 30.73, 46.48], ['Vladivostok', 131.89, 43.12], ['Irkutsk', 104.3, 52.29], ['Almaty', 76.95, 43.24], ['Arkhangelsk', 40.52, 64.54], ['Murmansk', 33.08, 68.97], ['Omsk', 73.37, 54.99], ['Krasnoyarsk', 92.87, 56.01], ['Yakutsk', 129.73, 62.03], ['Kuibyshev', 50.1, 53.2], ['Sevastopol', 33.52, 44.6], ['Khabarovsk', 135.07, 48.48]] },
  // Middle East
  { code: 'EGY', name: 'Egypt', adjective: 'Egyptian', color: '#c8b070', cities: [['Cairo', 31.24, 30.04], ['Alexandria', 29.92, 31.2], ['Khartoum', 32.53, 15.5], ['Aswan', 32.9, 24.09]] },
  { code: 'IRQ', name: 'Iraq', adjective: 'Iraqi', cities: [['Baghdad', 44.36, 33.31], ['Basra', 47.78, 30.51], ['Mosul', 43.13, 36.34]] },
  { code: 'IRN', name: 'Iran', adjective: 'Iranian', color: '#4a9a8a', cities: [['Tehran', 51.39, 35.69], ['Isfahan', 51.67, 32.65], ['Tabriz', 46.29, 38.08], ['Mashhad', 59.6, 36.3], ['Shiraz', 52.53, 29.59]] },
  { code: 'SAU', name: 'Saudi Arabia', adjective: 'Saudi', color: '#6a9a4a', cities: [['Riyadh', 46.72, 24.69], ['Mecca', 39.83, 21.42], ['Dhahran', 50.1, 26.29], ['Medina', 39.61, 24.47]] },
  { code: 'YEM', name: 'Yemen', adjective: 'Yemeni', cities: [["Sana'a", 44.21, 15.37], ['Aden', 45.03, 12.79]] },
  { code: 'OMA', name: 'Oman', adjective: 'Omani', cities: [['Muscat', 58.41, 23.59], ['Salalah', 54.09, 17.02]] },
  { code: 'AFG', name: 'Afghanistan', adjective: 'Afghan', cities: [['Kabul', 69.17, 34.53], ['Kandahar', 65.71, 31.63], ['Herat', 62.2, 34.35]] },
  // Asia
  { code: 'CHN', name: 'China', adjective: 'Chinese', color: '#c98a4a', cities: [['Chongqing', 106.55, 29.56], ['Chengdu', 104.07, 30.67], ['Xi\'an', 108.94, 34.34], ['Kunming', 102.83, 24.88], ['Changsha', 112.94, 28.23], ['Guilin', 110.29, 25.27], ['Lanzhou', 103.83, 36.06], ['Urumqi', 87.62, 43.83], ['Guiyang', 106.63, 26.65], ['Fuzhou', 119.3, 26.08], ['Kashgar', 75.99, 39.47], ['Xining', 101.78, 36.62]] },
  { code: 'JAP', name: 'Japan', adjective: 'Japanese', color: '#e0c84a', cities: [['Tokyo', 139.69, 35.69], ['Osaka', 135.5, 34.69], ['Seoul', 126.98, 37.57], ['Taipei', 121.56, 25.03], ['Shanghai', 121.47, 31.23], ['Beijing', 116.4, 39.9], ['Nanjing', 118.8, 32.06], ['Pyongyang', 125.76, 39.04], ['Wuhan', 114.31, 30.59], ['Fukuoka', 130.4, 33.59], ['Sapporo', 141.35, 43.06], ['Busan', 129.08, 35.18], ['Guangzhou', 113.26, 23.13], ['Qingdao', 120.38, 36.07], ['Tianjin', 117.2, 39.13]] },
  { code: 'MAN', name: 'Manchukuo', adjective: 'Manchurian', color: '#b8a050', cities: [['Hsinking', 125.32, 43.82], ['Harbin', 126.63, 45.76], ['Mukden', 123.43, 41.8], ['Dairen', 121.61, 38.91], ['Qiqihar', 123.92, 47.35]] },
  { code: 'MGL', name: 'Mongolia', adjective: 'Mongolian', cities: [['Ulaanbaatar', 106.91, 47.89], ['Khovd', 91.64, 48.0], ['Choibalsan', 114.5, 48.07]] },
  { code: 'TIB', name: 'Tibet', adjective: 'Tibetan', cities: [['Lhasa', 91.17, 29.65], ['Shigatse', 88.88, 29.27], ['Chamdo', 97.17, 31.14]] },
  { code: 'SIA', name: 'Siam', adjective: 'Siamese', color: '#a06ac8', cities: [['Bangkok', 100.5, 13.76], ['Chiang Mai', 98.99, 18.79], ['Khon Kaen', 102.84, 16.43]] },
  { code: 'IND', name: 'British India', adjective: 'Indian', color: '#d9825a', cities: [['New Delhi', 77.21, 28.61], ['Bombay', 72.88, 19.08], ['Calcutta', 88.36, 22.57], ['Madras', 80.27, 13.08], ['Karachi', 67.0, 24.86], ['Lahore', 74.36, 31.55], ['Rangoon', 96.2, 16.84], ['Hyderabad', 78.49, 17.39], ['Colombo', 79.86, 6.93], ['Bangalore', 77.59, 12.97], ['Dacca', 90.41, 23.81], ['Nagpur', 79.09, 21.15], ['Mandalay', 96.08, 21.95], ['Peshawar', 71.58, 34.01], ['Ahmedabad', 72.57, 23.02]] },
  { code: 'NEP', name: 'Nepal', adjective: 'Nepalese', cities: [['Kathmandu', 85.32, 27.72]] },
  { code: 'DEI', name: 'Dutch East Indies', adjective: 'East Indian', color: '#d8a060', cities: [['Batavia', 106.85, -6.21], ['Surabaya', 112.75, -7.25], ['Medan', 98.67, 3.6], ['Makassar', 119.43, -5.15], ['Balikpapan', 116.83, -1.27], ['Palembang', 104.76, -2.99], ['Hollandia', 140.72, -2.53], ['Pontianak', 109.33, -0.03]] },
  { code: 'INC', name: 'French Indochina', adjective: 'Indochinese', color: '#5a8ac8', cities: [['Hanoi', 105.85, 21.03], ['Saigon', 106.63, 10.82], ['Phnom Penh', 104.92, 11.56], ['Vientiane', 102.63, 17.98], ['Hué', 107.59, 16.46]] },
  { code: 'PHI', name: 'Philippines', adjective: 'Philippine', cities: [['Manila', 120.98, 14.6], ['Davao', 125.61, 7.07], ['Cebu', 123.89, 10.32]] },
  // Africa
  { code: 'LBR', name: 'Liberia', adjective: 'Liberian', cities: [['Monrovia', -10.8, 6.3]] },
  { code: 'SAF', name: 'South Africa', adjective: 'South African', color: '#5a9a6a', cities: [['Pretoria', 28.19, -25.75], ['Cape Town', 18.42, -33.92], ['Johannesburg', 28.05, -26.2], ['Durban', 31.02, -29.86], ['Windhoek', 17.08, -22.56], ['Port Elizabeth', 25.6, -33.96], ['Gaborone', 25.91, -24.65]] },
  { code: 'FWA', name: 'French West Africa', adjective: 'West African', color: '#7a9ad8', cities: [['Dakar', -17.47, 14.72], ['Bamako', -8.0, 12.64], ['Abidjan', -4.01, 5.36], ['Niamey', 2.11, 13.51], ['Conakry', -13.68, 9.64], ['Ouagadougou', -1.52, 12.37], ['Timbuktu', -3.0, 16.77], ['Nouakchott', -15.98, 18.08], ['Agadez', 7.99, 16.97], ['Lomé', 1.23, 6.13], ['Porto-Novo', 2.6, 6.5]] },
  { code: 'FEA', name: 'French Equatorial Africa', adjective: 'Equatorial', color: '#6a8ac0', cities: [['Brazzaville', 15.28, -4.27], ['Fort-Lamy', 15.04, 12.13], ['Bangui', 18.56, 4.39], ['Libreville', 9.45, 0.39], ['Douala', 9.7, 4.05], ['Yaoundé', 11.5, 3.85], ['Faya', 19.1, 17.92]] },
  { code: 'BCO', name: 'Belgian Congo', adjective: 'Congolese', color: '#8aa04a', cities: [['Léopoldville', 15.27, -4.44], ['Stanleyville', 25.19, 0.52], ['Élisabethville', 27.48, -11.66], ['Coquilhatville', 18.26, 0.05], ['Luluabourg', 22.42, -5.9], ['Usumbura', 29.36, -3.38]] },
  { code: 'BEA', name: 'British East Africa', adjective: 'East African', color: '#c87a7a', cities: [['Nairobi', 36.82, -1.29], ['Dar es Salaam', 39.21, -6.79], ['Kampala', 32.58, 0.35], ['Mombasa', 39.67, -4.04], ['Tabora', 32.8, -5.02], ['Mwanza', 32.9, -2.52]] },
  { code: 'BWA', name: 'British West Africa', adjective: 'West African', color: '#c8906a', cities: [['Lagos', 3.38, 6.52], ['Accra', -0.19, 5.6], ['Kano', 8.52, 12.0], ['Freetown', -13.23, 8.48], ['Kumasi', -1.62, 6.69], ['Maiduguri', 13.15, 11.85], ['Kaduna', 7.44, 10.52]] },
  { code: 'RHO', name: 'Rhodesia', adjective: 'Rhodesian', cities: [['Salisbury', 31.05, -17.83], ['Lusaka', 28.32, -15.39], ['Bulawayo', 28.58, -20.15], ['Blantyre', 35.0, -15.79], ['Livingstone', 25.85, -17.84]] },
  { code: 'IEA', name: 'Italian East Africa', adjective: 'East African', color: '#7ab05a', cities: [['Addis Ababa', 38.75, 9.03], ['Asmara', 38.93, 15.32], ['Mogadishu', 45.32, 2.05], ['Gondar', 37.47, 12.6], ['Harar', 42.12, 9.31], ['Kismayo', 42.54, -0.36], ['Hargeisa', 44.06, 9.56]] },
  { code: 'ANG', name: 'Angola', adjective: 'Angolan', cities: [['Luanda', 13.23, -8.84], ['Benguela', 13.41, -12.58], ['Huambo', 15.74, -12.78], ['Menongue', 17.69, -14.66]] },
  { code: 'MOZ', name: 'Mozambique', adjective: 'Mozambican', cities: [['Lourenço Marques', 32.57, -25.97], ['Beira', 34.84, -19.84], ['Nampula', 39.27, -15.12]] },
  // Americas
  { code: 'USA', name: 'United States', adjective: 'American', color: '#4a8a6a', cities: [['Washington', -77.04, 38.91], ['New York', -74.0, 40.71], ['Chicago', -87.63, 41.88], ['Los Angeles', -118.24, 34.05], ['San Francisco', -122.42, 37.77], ['Houston', -95.37, 29.76], ['Seattle', -122.33, 47.61], ['Detroit', -83.05, 42.33], ['New Orleans', -90.07, 29.95], ['Denver', -104.99, 39.74], ['Atlanta', -84.39, 33.75], ['Kansas City', -94.58, 39.1], ['Anchorage', -149.9, 61.22], ['Fairbanks', -147.72, 64.84], ['Minneapolis', -93.27, 44.98], ['Phoenix', -112.07, 33.45], ['Boston', -71.06, 42.36], ['Miami', -80.19, 25.76], ['Dallas', -96.8, 32.78], ['Salt Lake City', -111.89, 40.76], ['San Juan', -66.1, 18.47]] },
  { code: 'CAN', name: 'Canada', adjective: 'Canadian', color: '#b85a5a', cities: [['Ottawa', -75.7, 45.42], ['Montreal', -73.57, 45.5], ['Toronto', -79.38, 43.65], ['Vancouver', -123.12, 49.28], ['Winnipeg', -97.14, 49.9], ['Halifax', -63.57, 44.65], ['Edmonton', -113.49, 53.55], ['Quebec', -71.21, 46.81], ['Churchill', -94.17, 58.77], ['Regina', -104.62, 50.45], ['Yellowknife', -114.37, 62.45], ['Whitehorse', -135.06, 60.72], ['St. John\'s', -52.71, 47.56]] },
  { code: 'MEX', name: 'Mexico', adjective: 'Mexican', color: '#8a6a4a', cities: [['Mexico City', -99.13, 19.43], ['Monterrey', -100.32, 25.69], ['Guadalajara', -103.35, 20.66], ['Veracruz', -96.13, 19.17], ['Chihuahua', -106.09, 28.63], ['Mérida', -89.59, 20.97], ['Hermosillo', -110.96, 29.07]] },
  { code: 'GUA', name: 'Guatemala', adjective: 'Guatemalan', cities: [['Guatemala City', -90.51, 14.63]] },
  { code: 'HON', name: 'Honduras', adjective: 'Honduran', cities: [['Tegucigalpa', -87.19, 14.07]] },
  { code: 'ELS', name: 'El Salvador', adjective: 'Salvadoran', cities: [['San Salvador', -89.19, 13.69]] },
  { code: 'NIC', name: 'Nicaragua', adjective: 'Nicaraguan', cities: [['Managua', -86.25, 12.11]] },
  { code: 'CRC', name: 'Costa Rica', adjective: 'Costa Rican', cities: [['San José', -84.09, 9.93]] },
  { code: 'PAN', name: 'Panama', adjective: 'Panamanian', cities: [['Panama City', -79.52, 8.98]] },
  { code: 'CUB', name: 'Cuba', adjective: 'Cuban', cities: [['Havana', -82.37, 23.11], ['Santiago de Cuba', -75.82, 20.02]] },
  { code: 'HAI', name: 'Haiti', adjective: 'Haitian', cities: [['Port-au-Prince', -72.34, 18.59]] },
  { code: 'DOM', name: 'Dominican Republic', adjective: 'Dominican', cities: [['Ciudad Trujillo', -69.93, 18.49]] },
  { code: 'COL', name: 'Colombia', adjective: 'Colombian', cities: [['Bogotá', -74.07, 4.71], ['Medellín', -75.56, 6.24], ['Barranquilla', -74.8, 10.96], ['Cali', -76.53, 3.45], ['Leticia', -69.94, -4.21]] },
  { code: 'VEN', name: 'Venezuela', adjective: 'Venezuelan', cities: [['Caracas', -66.9, 10.48], ['Maracaibo', -71.64, 10.65], ['Ciudad Bolívar', -63.55, 8.12]] },
  { code: 'ECU', name: 'Ecuador', adjective: 'Ecuadorian', cities: [['Quito', -78.47, -0.18], ['Guayaquil', -79.89, -2.19]] },
  { code: 'PER', name: 'Peru', adjective: 'Peruvian', cities: [['Lima', -77.04, -12.05], ['Arequipa', -71.54, -16.41], ['Iquitos', -73.25, -3.75], ['Trujillo', -79.03, -8.11], ['Cuzco', -71.97, -13.53]] },
  { code: 'BOL', name: 'Bolivia', adjective: 'Bolivian', cities: [['La Paz', -68.15, -16.5], ['Santa Cruz', -63.18, -17.78], ['Cochabamba', -66.16, -17.39]] },
  { code: 'BRA', name: 'Brazil', adjective: 'Brazilian', color: '#5ab06a', cities: [['Rio de Janeiro', -43.17, -22.91], ['São Paulo', -46.63, -23.55], ['Salvador', -38.5, -12.97], ['Recife', -34.88, -8.05], ['Belém', -48.5, -1.46], ['Manaus', -60.02, -3.12], ['Porto Alegre', -51.23, -30.03], ['Belo Horizonte', -43.94, -19.92], ['Cuiabá', -56.1, -15.6], ['Fortaleza', -38.54, -3.73], ['Goiânia', -49.25, -16.68], ['Porto Velho', -63.9, -8.76], ['Teresina', -42.8, -5.09], ['Boa Vista', -60.67, 2.82], ['Campo Grande', -54.62, -20.47]] },
  { code: 'PAR', name: 'Paraguay', adjective: 'Paraguayan', cities: [['Asunción', -57.58, -25.26], ['Filadelfia', -60.03, -22.35]] },
  { code: 'URU', name: 'Uruguay', adjective: 'Uruguayan', cities: [['Montevideo', -56.16, -34.9]] },
  { code: 'ARG', name: 'Argentina', adjective: 'Argentine', color: '#7ab0d8', cities: [['Buenos Aires', -58.38, -34.6], ['Córdoba', -64.18, -31.42], ['Rosario', -60.64, -32.95], ['Mendoza', -68.83, -32.89], ['Tucumán', -65.22, -26.81], ['Bahía Blanca', -62.27, -38.72], ['Comodoro Rivadavia', -67.5, -45.86], ['Neuquén', -68.06, -38.95], ['Río Gallegos', -69.22, -51.62], ['Salta', -65.41, -24.78]] },
  { code: 'CHL', name: 'Chile', adjective: 'Chilean', cities: [['Santiago', -70.67, -33.45], ['Valparaíso', -71.62, -33.05], ['Antofagasta', -70.4, -23.65], ['Concepción', -73.05, -36.83], ['Punta Arenas', -70.91, -53.16], ['Puerto Montt', -72.94, -41.47]] },
  // Oceania
  { code: 'AUS', name: 'Australia', adjective: 'Australian', color: '#d8b04a', cities: [['Canberra', 149.13, -35.28], ['Sydney', 151.21, -33.87], ['Melbourne', 144.96, -37.81], ['Brisbane', 153.03, -27.47], ['Perth', 115.86, -31.95], ['Adelaide', 138.6, -34.93], ['Darwin', 130.84, -12.46], ['Port Moresby', 147.18, -9.44], ['Alice Springs', 133.88, -23.7], ['Townsville', 146.82, -19.26], ['Rabaul', 152.18, -4.2], ['Kalgoorlie', 121.47, -30.75], ['Broome', 122.24, -17.96], ['Hobart', 147.33, -42.88]] },
  { code: 'NZL', name: 'New Zealand', adjective: 'New Zealand', cities: [['Wellington', 174.78, -41.29], ['Auckland', 174.76, -36.85], ['Christchurch', 172.64, -43.53]] },
];

/** Modern country (Natural Earth 1:110m name) → 1939 power code. */
export const COUNTRY_TO_POWER: Record<string, string> = {
  // Europe
  'United Kingdom': 'GBR', Ireland: 'IRL', France: 'FRA', Spain: 'ESP', Portugal: 'POR', Belgium: 'BEL', Luxembourg: 'BEL',
  Netherlands: 'NED', Switzerland: 'SUI', Germany: 'GER', Austria: 'GER', Czechia: 'GER', Italy: 'ITA', Albania: 'ITA',
  Poland: 'POL', Slovakia: 'SVK', Hungary: 'HUN', Romania: 'ROM', Moldova: 'ROM', Bulgaria: 'BUL',
  Slovenia: 'YUG', Croatia: 'YUG', 'Bosnia and Herz.': 'YUG', Serbia: 'YUG', Montenegro: 'YUG', Kosovo: 'YUG', Macedonia: 'YUG',
  Greece: 'GRE', Turkey: 'TUR', Cyprus: 'GBR', 'N. Cyprus': 'GBR',
  Denmark: 'DEN', Iceland: 'DEN', Greenland: 'DEN', Norway: 'NOR', Sweden: 'SWE', Finland: 'FIN',
  Estonia: 'EST', Latvia: 'LAT', Lithuania: 'LIT',
  Russia: 'SOV', Ukraine: 'SOV', Belarus: 'SOV', Georgia: 'SOV', Armenia: 'SOV', Azerbaijan: 'SOV', Kazakhstan: 'SOV',
  Uzbekistan: 'SOV', Turkmenistan: 'SOV', Kyrgyzstan: 'SOV', Tajikistan: 'SOV',
  // Middle East
  Egypt: 'EGY', Sudan: 'EGY', 'S. Sudan': 'EGY', Iraq: 'IRQ', Iran: 'IRN', 'Saudi Arabia': 'SAU', Yemen: 'YEM', Oman: 'OMA',
  'United Arab Emirates': 'GBR', Qatar: 'GBR', Kuwait: 'GBR', Israel: 'GBR', Palestine: 'GBR', Jordan: 'GBR',
  Syria: 'FRA', Lebanon: 'FRA', Afghanistan: 'AFG',
  // Asia
  China: 'CHN', Taiwan: 'JAP', Japan: 'JAP', 'North Korea': 'JAP', 'South Korea': 'JAP', Mongolia: 'MGL',
  Thailand: 'SIA', India: 'IND', Pakistan: 'IND', Bangladesh: 'IND', Myanmar: 'IND', 'Sri Lanka': 'IND', Bhutan: 'IND', Nepal: 'NEP',
  Indonesia: 'DEI', 'Timor-Leste': 'POR', Vietnam: 'INC', Laos: 'INC', Cambodia: 'INC', Philippines: 'PHI',
  Malaysia: 'GBR', Brunei: 'GBR',
  // Africa
  Morocco: 'FRA', Algeria: 'FRA', Tunisia: 'FRA', Madagascar: 'FRA', Djibouti: 'FRA', 'W. Sahara': 'ESP', 'Eq. Guinea': 'ESP',
  Libya: 'ITA', Eritrea: 'IEA', Ethiopia: 'IEA', Somalia: 'IEA', Somaliland: 'IEA',
  Mauritania: 'FWA', Senegal: 'FWA', Mali: 'FWA', Guinea: 'FWA', "Côte d'Ivoire": 'FWA', 'Burkina Faso': 'FWA', Niger: 'FWA', Benin: 'FWA', Togo: 'FWA',
  Chad: 'FEA', 'Central African Rep.': 'FEA', Congo: 'FEA', Gabon: 'FEA', Cameroon: 'FEA',
  'Dem. Rep. Congo': 'BCO', Rwanda: 'BCO', Burundi: 'BCO',
  Kenya: 'BEA', Uganda: 'BEA', Tanzania: 'BEA',
  Nigeria: 'BWA', Ghana: 'BWA', 'Sierra Leone': 'BWA', Gambia: 'BWA', 'Guinea-Bissau': 'POR',
  Zambia: 'RHO', Zimbabwe: 'RHO', Malawi: 'RHO',
  'South Africa': 'SAF', Namibia: 'SAF', Botswana: 'SAF', Lesotho: 'SAF', eSwatini: 'SAF',
  Angola: 'ANG', Mozambique: 'MOZ', Liberia: 'LBR',
  // Americas
  'United States of America': 'USA', 'Puerto Rico': 'USA', Canada: 'CAN', Mexico: 'MEX',
  Guatemala: 'GUA', Belize: 'GBR', Honduras: 'HON', 'El Salvador': 'ELS', Nicaragua: 'NIC', 'Costa Rica': 'CRC', Panama: 'PAN',
  Cuba: 'CUB', Haiti: 'HAI', 'Dominican Rep.': 'DOM', Jamaica: 'GBR', Bahamas: 'GBR', 'Trinidad and Tobago': 'GBR',
  Colombia: 'COL', Venezuela: 'VEN', Ecuador: 'ECU', Peru: 'PER', Bolivia: 'BOL', Brazil: 'BRA', Paraguay: 'PAR',
  Uruguay: 'URU', Argentina: 'ARG', Chile: 'CHL', Guyana: 'GBR', Suriname: 'NED', 'Falkland Is.': 'GBR',
  // Oceania
  Australia: 'AUS', 'Papua New Guinea': 'AUS', 'Solomon Is.': 'GBR', Fiji: 'GBR', Vanuatu: 'FRA', 'New Caledonia': 'FRA',
  'New Zealand': 'NZL', 'Fr. S. Antarctic Lands': 'FRA',
};

/** 1939 border cuts that modern polygons don't capture. */
export function historicPowerAt(country: string, lon: number, lat: number): string | null {
  switch (country) {
    case 'Belarus':
      if (lon < 27.3) return 'POL'; // Kresy (interwar eastern Poland)
      break;
    case 'Ukraine':
      if (lon < 26.3 && lat > 48.2) return 'POL'; // Galicia and Volhynia
      if (lon < 25.6 && lat <= 48.2) return 'HUN'; // Carpathian Ruthenia (March 1939)
      if (lon < 29.5 && lat <= 48.6 && lat > 47.6) return 'ROM'; // Northern Bukovina
      if (lon > 28.3 && lon < 30.2 && lat < 46.6 && lat > 45.2) return 'ROM'; // southern Bessarabia
      break;
    case 'Lithuania':
      if (lon > 24.8 && lat < 55.3) return 'POL'; // Wilno region
      break;
    case 'Russia':
      if (lon < 23 && lat < 55.5) return 'GER'; // East Prussia (Kaliningrad)
      if (lat < 50.5 && lon > 141.8 && lon < 145) return 'JAP'; // Karafuto (South Sakhalin)
      break;
    case 'Poland':
      if (lat > 53.4 && lon > 19.3 && lon < 22.8) return 'GER'; // southern East Prussia
      if (lon < 16.2 || (lat > 53.3 && lon < 17.2) || (lat < 51.2 && lon < 18.1)) return 'GER'; // Pomerania, Silesia
      break;
    case 'China':
      if (lat > 40.3 && lon > 117.5 && !(lon < 119 && lat < 40.9)) return 'MAN'; // Manchukuo
      if (lon > 112.5 && lat > 28.3 && lat < 40.3) return 'JAP'; // occupied North and East China
      if (lon > 112.8 && lat < 23.6 && lat > 21.5) return 'JAP'; // Canton
      if (lon < 92.5 && lat < 36.3 && lon > 78.4) return 'TIB';
      if (lon < 99 && lon >= 92.5 && lat < 33.5 && lat > 27.8) return 'TIB';
      break;
    case 'Somalia':
      if (lat > 9.3 && lon < 48.6) return 'GBR'; // British Somaliland
      break;
    case 'Morocco':
      if (lat > 34.6 && lon < -2.5) return 'ESP'; // Spanish Morocco
      break;
    case 'Cameroon':
      if (lon < 11.5 && lat > 4.6) return 'BWA'; // British Cameroons
      break;
  }
  return COUNTRY_TO_POWER[country] ?? null;
}

export const HISTORIC_BY_CODE: Record<string, HistoricPower> = Object.fromEntries(HISTORIC_POWERS.map((p) => [p.code, p]));
