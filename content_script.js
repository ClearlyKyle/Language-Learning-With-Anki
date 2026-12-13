(function ()
{
    console.log("----- [content_script.js] LOADED");

    const CONSOLE_LOGGING = true;
    if (!CONSOLE_LOGGING) console.log = function () { };

    //
    // GLOBALS
    //

    // NOTE : None of this will be presist between page loads
    let llw_screenshot_filenames = [];
    let llw_audio_filenames = [];

    let llw_saved_words = [];  // NOTE : On extension removal, this stored list will be lost!
    let llw_highlight_colour = 'LightCoral';
    let llw_highlight_words = true;
    let llw_pause_on_saved_word = false;

    const llw_anki_btn = document.createElement("div");
    llw_anki_btn.className = "llw_anki_btn lln-external-dict-btn tippy";
    llw_anki_btn.innerHTML = "Anki";
    llw_anki_btn.setAttribute("data-tippy-content", "Send to Anki");

    let llw_highlight_style_element = null;

    const llw_remove_highlight_word_btn = document.createElement("div");
    llw_remove_highlight_word_btn.className = "llw_remove_highlight_word_btn-btn lln-external-dict-btn tippy";
    llw_remove_highlight_word_btn.innerHTML = "RC";
    llw_remove_highlight_word_btn.setAttribute("data-tippy-content", "Remove word from being highlighted");
    llw_remove_highlight_word_btn.onclick = Highlight_Words_Remove_Word;

    const llw_remove_audio_btn = document.createElement("div");
    llw_remove_audio_btn.className = "llw_remove_audio_btn-btn lln-external-dict-btn tippy";
    llw_remove_audio_btn.innerHTML = "RA";
    llw_remove_audio_btn.setAttribute("data-tippy-content", "Remove audio for current sub from the cache");
    llw_remove_audio_btn.onclick = Subtitle_Audio_Remove;

    const llw_btns = [llw_anki_btn, llw_remove_highlight_word_btn, llw_remove_audio_btn];

    let llw_last_clicked_sub_index = null;

    const llw_screenshot_mime_type = 'image/jpeg';
    const llw_screenshot_extension = 'jpg';
    const llw_screenshot_width = 640;
    const llw_image_quality = 0.8;
    let llw_capture_canvas = null;

    const llw_audio_maximum_recording_time = 16; // seconds


    //
    // STARTUP
    //

    if (document.readyState === "loading")
    {
        document.addEventListener("DOMContentLoaded", () => Init());
    }
    else
    {
        Init();
    }

    function Init()
    {
        let llw_search_class_name = "";

        if (window.location.hostname.includes("netflix"))
        {
            llw_search_class_name = "lln-netflix";
        }
        else if (window.location.hostname.includes("youtube"))
        {
            llw_search_class_name = "lln-youtube";
        }
        else
        {
            alert("Wrong website!");
            return;
        }

        // We loop for the body to had the correct "lln" class name set
        let check_dict_wrap_exists = setInterval(function ()
        {
            const lln_element = document.getElementsByClassName(llw_search_class_name)[0];
            if (lln_element)
            {
                clearInterval(check_dict_wrap_exists);
                console.log(`'${llw_search_class_name}' class has been found!`)

                Highlight_Words_Setup();
            }
        }, 100);

        // Watch for the dictionary popup being created, one check per frame
        let popup_check_queued = false;
        const popup_observer = new MutationObserver(() =>
        {
            if (popup_check_queued) return;

            popup_check_queued = true;
            requestAnimationFrame(() =>
            {
                popup_check_queued = false;
                Add_Anki_Button_To_Popup_Dictionary();
            });
        });
        popup_observer.observe(document.body, { childList: true, subtree: true });

        // updated on every word click outside the popup, so it can't go stale
        document.addEventListener('mousedown', (event) =>
        {
            const word_element = event.target.closest('.lln-word');
            if (!word_element || word_element.closest('.lln-full-dict'))
            {
                return;  // not a word click, or a click on an example sentence inside the popup
            }

            const row_element = word_element.closest('.lln-sentence-wrap');
            llw_last_clicked_sub_index = row_element ? row_element.dataset.index : null;
        }, true);  // capture phase, so it runs before Language Reactor's own handlers


        llw_anki_btn.onclick = (event) =>
        {
            const current_sub_index = document.getElementById('lln-subs')?.dataset.index;

            if (llw_last_clicked_sub_index !== null && llw_last_clicked_sub_index !== current_sub_index)
            {
                Handle_Jump_To_Subtitle_With_Sidebar();  // clicked a different line, so jump to it first
            }
            else
            {
                Subtitle_Dictionary_Get_Data(event);
            }
        };
    }

    //
    // DICTIONARY SETUP
    //

    function Add_Anki_Button_To_Popup_Dictionary()
    {
        if (document.getElementsByClassName('llw_anki_btn').length)
        {
            console.log("The Anki button is somewhere, so we wont add it again");
            return;
        }

        // older version uses              'lln-external-dicts-container'
        // Language Reactor 6.0.1 uses     'lln-dict-external'
        const btn_location = document.querySelector('.lln-dict-external, .lln-external-dicts-container');
        if (!btn_location)
        {
            return;  // popup not open (or not rendered yet), the observer will call again
        }

        const info_btn = btn_location.querySelector('.lln-info-btn');
        if (info_btn)
        {
            info_btn.before(...llw_btns);
        }
        else
        {
            btn_location.append(...llw_btns);
        }

        console.log("Anki button has been added!!");
    }

    //
    // VIDEO
    //

    function Video_Get_URL()
    {
        let time_stamped_url = "url_here";
        let video_id = "1234";
        let current_time = 0;

        if (window.location.href.includes("youtube.com/watch"))
        {
            const rawid = window.location.search.split('v=')[1];
            const ampersand_position = rawid.indexOf('&');

            if (ampersand_position != -1)
            {
                video_id = rawid.substring(0, ampersand_position);
            }
            else
            {
                video_id = rawid;
            }

            const video_element = document.getElementsByClassName("video-stream")[0];
            if (!video_element)
            {
                console.warn("Video_Get_URL youtube: Missing video element!");
            }
            else
            {
                current_time = video_element.currentTime;

                // example: https://youtu.be/RksaXQ4C1TA?t=123
                time_stamped_url = "https://youtu.be/" + video_id + "?t=" + current_time.toFixed();
            }
        }
        else if (window.location.href.includes("netflix.com/watch"))
        {
            const page_url = window.location.href;
            const pattern = /(?:title|watch)\/(\d+)/;
            const match = page_url.match(pattern);

            if (match && match[1])
            {
                video_id = match[1];
            }

            const video_element = document.querySelector("video");
            if (!video_element)
            {
                console.warn("Video_Get_URL netflix: Missing video element!");
            }
            else
            {
                current_time = video_element.currentTime;

                // https://www.netflix.com/watch/70196252?t=349
                time_stamped_url = "https://www.netflix.com/watch/" + video_id + "?t=" + current_time.toFixed();
            }
        }
        else
        {
            console.error("What website are we on?");
        }

        return [time_stamped_url, video_id, current_time];
    }

    function Video_Get_Element()
    {
        const { hostname, pathname } = window.location;

        if (hostname.endsWith('youtube.com') && pathname === '/watch')
        {
            return document.getElementsByTagName('video')[0];
        }

        // TODO : Netflix audio collecting
        return null;
    }

    //
    // SIDEBAR (subtitle list)
    //

    function Handle_Jump_To_Subtitle_With_Sidebar()
    {
        // When we click a word in the sidebar that is not the current subtitle, we jump to that
        // subtitle in the video, pause, then send the relevant data to anki
        console.log("[Handle_Jump_To_Subtitle_With_Sidebar] Side Bar Dictionary has been clicked...");

        const sidebar_row = document.querySelector(`#lln-vertical-view-subs [data-index="${llw_last_clicked_sub_index}"]`);
        if (!sidebar_row)
        {
            console.warn("[Handle_Jump_To_Subtitle_With_Sidebar] Could not find the sidebar row for index " + llw_last_clicked_sub_index);
            return;
        }

        const video_element = Video_Get_Element();
        if (!video_element)
        {
            console.warn("[Handle_Jump_To_Subtitle_With_Sidebar] Could not find the video element");
            return;
        }

        let has_sent = false;
        const send_to_anki = () =>
        {
            if (has_sent)
            {
                return;
            }
            has_sent = true;
            clearTimeout(fallback_timer);

            video_element.pause();
            Subtitle_Dictionary_Get_Data();
        };

        video_element.addEventListener('seeked', send_to_anki, { once: true });

        const fallback_timer = setTimeout(send_to_anki, 2000);

        // clicking the row makes Language Reactor seek to that subtitle
        sidebar_row.click();
        video_element.pause();
    }

    //
    // SCREENSHOT
    //

    function Capture_Youtube_Frame()
    {
        const video_element = Video_Get_Element();
        if (!video_element || video_element.readyState < 2 || video_element.videoWidth === 0)
        {
            throw new Error('YouTube video_element is not ready');
        }

        // keep video's aspect ratio instead of stretching to a fixed height
        const width = llw_screenshot_width;
        const height = Math.round(width * video_element.videoHeight / video_element.videoWidth);

        if (!llw_capture_canvas)
        {
            llw_capture_canvas = document.createElement('canvas');
        }
        if (llw_capture_canvas.width !== width || llw_capture_canvas.height !== height)
        {
            llw_capture_canvas.width = width;
            llw_capture_canvas.height = height;
        }

        llw_capture_canvas.getContext('2d').drawImage(video_element, 0, 0, width, height);

        const data_url = llw_capture_canvas.toDataURL(llw_screenshot_mime_type, llw_image_quality);
        const data = data_url.slice(data_url.indexOf(',') + 1);

        return data;
    }

    function Video_Get_Screenshot()
    {
        const { hostname, pathname } = window.location;

        if (hostname.endsWith('youtube.com') && pathname === '/watch')
        {
            const image_data = Capture_Youtube_Frame();
            return Promise.resolve(image_data);
        }

        if (hostname.endsWith('netflix.com') && pathname.startsWith('/watch'))
        {
            const dictionary_element = document.getElementsByClassName('lln-full-dict')[0];
            const extern_dict_row_element = document.getElementsByClassName('lln-external-dicts-row')[0];

            dictionary_element.style.visibility = "hidden";
            extern_dict_row_element.style.visibility = "hidden";

            console.log('Dictionary Element is now hidden, I hope');

            return new Promise(function (resolve, reject) 
            {
                setTimeout(function ()
                {
                    chrome.runtime.sendMessage({ action: 'captureVisibleTab' }, function (response) 
                    {
                        if (response && response.imageData) 
                        {
                            // Do we need to rest this as visible again?
                            dictionary_element.style.visibility = "visible";
                            extern_dict_row_element.style.visibility = "visible";

                            const img = new Image();
                            img.onload = function () 
                            {
                                const image_data = img.src.replace(/^data:image\/(png|jpg);base64,/, "");
                                resolve(image_data);
                            };
                            img.src = response.imageData;
                        }
                        else 
                        {
                            reject(new Error('Failed to capture image data'));
                        }
                    });
                }, 500);
            });
        }

        return Promise.resolve([100, 100, 0]);
    }

    //
    // AUDIO
    //

    async function Video_Get_Audio()
    {
        let video_element = Video_Get_Element();
        if (!video_element)
        {
            console.warn("No video element found to get audio");
            return null;
        }

        const audio_play_button = document.getElementsByClassName('lln-subs-replay-btn')[0];
        if (!audio_play_button)
        {
            console.warn("No subtitle audio play button!");
            return null;
        }

        const stream = video_element.captureStream();
        const all_tracks = stream.getTracks();
        const audio_tracks = stream.getAudioTracks();
        if (audio_tracks.length === 0)
        {
            all_tracks.forEach(function (track) { track.stop(); });
            console.warn("Video has no audio tracks to record");
            return null;
        }

        const preferred_mime_type = 'audio/webm;codecs=opus';
        const recorder_options = MediaRecorder.isTypeSupported(preferred_mime_type)
            ? { mimeType: preferred_mime_type, audioBitsPerSecond: 48000 }
            : {};

        const auto_pause_element = document.getElementsByClassName('lln-toggle')[0];
        const chunks = [];

        return new Promise(function (resolve, reject)
        {
            let recorder = null;
            let timeout_id = 0;
            let is_cleaned_up = false;
            let turned_on_auto_pause = false;

            function cleanup() // every exit path goes through here
            {
                if (is_cleaned_up) return;
                is_cleaned_up = true;

                clearTimeout(timeout_id);
                video_element.removeEventListener('pause', stop_recording);
                all_tracks.forEach(function (track) { track.stop(); });

                if (turned_on_auto_pause)
                {
                    auto_pause_element.click();
                    console.log("Autopause has been turned back OFF");
                }
            }

            function stop_recording()
            {
                if (recorder && recorder.state !== 'inactive')
                {
                    recorder.stop();
                }
            }

            try
            {
                recorder = new MediaRecorder(new MediaStream(audio_tracks), recorder_options);

                recorder.ondataavailable = function (event)
                {
                    if (event.data.size > 0)
                    {
                        chunks.push(event.data);
                    }
                };

                recorder.onerror = function (event)
                {
                    cleanup();
                    reject(event.error);
                };

                recorder.onstop = async function ()
                {
                    cleanup();
                    try
                    {
                        const blob = new Blob(chunks, { type: recorder.mimeType });
                        const reader = new FileReader();
                        reader.onloadend = () =>
                        {
                            const audio_data = reader.result.split(',')[1];
                            resolve(audio_data);
                        };
                        reader.readAsDataURL(blob);
                    }
                    catch (error)
                    {
                        reject(error);
                    }
                };

                if (auto_pause_element && !auto_pause_element.checked)
                {
                    auto_pause_element.click();
                    turned_on_auto_pause = true;
                    console.log("Autopause has been turned ON");
                }

                // autopause pausing the video at the end of the subtitle is our stop signal
                video_element.addEventListener('pause', stop_recording);

                timeout_id = setTimeout(function ()
                {
                    console.log(`Audio recording stopped after ${llw_audio_maximum_recording_time} seconds`);
                    stop_recording();
                }, llw_audio_maximum_recording_time * 1000); // ms = s * 1000

                console.log("Audio recording started");
                recorder.start();
                audio_play_button.click();
            }
            catch (error)
            {
                cleanup();
                reject(error);
            }
        });
    }

    function Subtitle_Audio_Remove()
    {
        let sub_index = 0;
        const element = document.querySelector('#lln-subs');
        if (element)
        {
            sub_index = element.dataset.index;
        }

        const [video_url, video_id, video_current_time] = Video_Get_URL();

        const audio_filename = `LLW_to_Anki_${video_id}_${sub_index}.webm`;

        llw_audio_filenames = llw_audio_filenames.filter(name => name !== audio_filename);
    }

    async function Subtitle_Dictionary_Get_Data() // This is where we pull all the data we want from the popup dictionary
    {
        const permission_data = '{"action":"requestPermission","version":6}';

        // since we check for permission every call, it can also be used as a way to check if anki is open
        // then we will only collect the data for the card when anki is open

        chrome.storage.local.get(
            [
                "ankiDeckNameSelected",
                "ankiNoteNameSelected",
                "ankiFieldScreenshotSelected",
                "ankiSubtitleSelected",
                "ankiSubtitleTranslation",
                "ankiWordSelected",
                "ankiBasicTranslationSelected",
                "ankiExampleSentencesSelected",
                "ankiOtherTranslationSelected",
                "ankiBaseFormSelected",
                "ankiAiAssistantSelected",
                "ankiAudioSelected",
                "ankiFieldURL",
                "ankiConnectUrl",
                "ankiExampleSentenceSource",
                "ankiHighLightSavedWords",
            ],
            async ({
                ankiDeckNameSelected,
                ankiNoteNameSelected,
                ankiFieldScreenshotSelected,
                ankiSubtitleSelected,
                ankiSubtitleTranslation,
                ankiWordSelected,
                ankiBasicTranslationSelected,
                ankiExampleSentencesSelected,
                ankiOtherTranslationSelected,
                ankiBaseFormSelected,
                ankiAiAssistantSelected,
                ankiAudioSelected,
                ankiFieldURL,
                ankiConnectUrl,
                ankiExampleSentenceSource,
                ankiHighLightSavedWords,
            }) =>
            {
                fetch(ankiConnectUrl, { // get this URL earlier and only do one permission check?
                    method: "POST",
                    body: permission_data,
                })
                    .then(async () => 
                    {
                        console.log("[Subtitle_Dictionary_Get_Data] Getting Data for Anki...");

                        let card_data = {};
                        let image_data = {};
                        let audio_data = {};

                        const [video_url, video_id, video_current_time] = Video_Get_URL();
                        if (video_current_time === 0) console.warn("We did not get a current time");

                        if (ankiFieldURL)
                        {
                            console.log("Fill ankiFieldURL");

                            card_data[ankiFieldURL] = video_url;
                        }

                        if (ankiFieldScreenshotSelected) 
                        {
                            console.log("Fill ankiFieldScreenshotSelected");

                            const image_filename = `LLW_to_Anki_${video_id}_${video_current_time}.png`;

                            if (!llw_screenshot_filenames.includes(image_filename))
                            {
                                const captured_image_data = await Video_Get_Screenshot();
                                if (captured_image_data)
                                {
                                    llw_screenshot_filenames.push(image_filename);
                                    console.log(`${image_filename} added to screenshot list`);

                                    image_data['data'] = captured_image_data;
                                    image_data['filename'] = image_filename;

                                    card_data[ankiFieldScreenshotSelected] = '<img src="' + image_filename + '" />';
                                }
                                else
                                {
                                    console.log("We did not get anything back for the Screenshot data");
                                }
                            }
                            else
                            {
                                console.log(`${image_filename} already exists`);
                                card_data[ankiFieldScreenshotSelected] = '<img src="' + image_filename + '" />';
                            }
                        }

                        // The popup dictionary window
                        let selected_word = "";
                        let word_base_form = "";
                        const dict_context = document.getElementsByClassName('lln-dict-contextual')[0];
                        if (dict_context)
                        {
                            // Language Reactor 6.0.1 has a dedicated word element, older versions need the child index fallback
                            const word_element = dict_context.querySelector('.lln-dict-word') ?? dict_context.children[1];
                            selected_word = word_element?.innerText ?? "";

                            const selected_element = document.getElementsByClassName('lln-is-open-in-full-dict')[0];
                            word_base_form = selected_element?.dataset.wordKey?.split('|')[1] ?? selected_word;
                            Highlight_Words_Word_Saved(word_base_form);

                            if (ankiBaseFormSelected)
                            {
                                console.log("Fill ankiBaseFormSelected");

                                card_data[ankiBaseFormSelected] = word_base_form;
                            }

                            if (ankiWordSelected)
                            {
                                console.log("Fill ankiWordSelected");

                                card_data[ankiWordSelected] = selected_word;
                            }

                            // Get basic translation (this is top of the popup dic)
                            if (ankiBasicTranslationSelected)
                            {
                                console.log("Fill ankiBasicTranslationSelected");

                                const translation_text = dict_context.innerText; // ex: '3k\nвпечатлениях\nimpressions'

                                const translation_text_without_most_common_number = translation_text.split("\n").slice(1); // removing the 3k, 2k, 4k, from the translation

                                card_data[ankiBasicTranslationSelected] = translation_text_without_most_common_number.join('<br>'); // replace line brea '\n' with <br> tag
                            }
                        }
                        else
                        {
                            console.log("Error finding 'lln-dict-contextual', unable to get the selected word");
                        }

                        // Get full definition (this is the difinitions provided bellow the AI part)
                        // base form is the form of the word found in a dictionary
                        const full_definition_element = document.getElementsByClassName('lln-dict-section-full');
                        if (full_definition_element.length)
                        {
                            if (ankiOtherTranslationSelected)
                            {
                                console.log("Fill ankiOtherTranslationSelected");

                                card_data[ankiOtherTranslationSelected] = full_definition_element[0].innerHTML;
                            }

                            // TODO : we can get the word grammar form here: "noun", "verb"...
                            //if (ankiGrammarForm)
                            //{
                            //    const grammar = full_definition_element[0].querySelector("span");

                            //    card_data[ankiOtherTranslationSelected] = grammar.innerText;
                            //}
                        }

                        if (ankiSubtitleSelected)
                        {
                            console.log("Fill ankiSubtitleSelected");

                            const subtitle_element = document.getElementsByClassName('lln-subs');
                            if (subtitle_element.length)
                            {
                                const subtitle = subtitle_element[0].innerText;

                                card_data[ankiSubtitleSelected] = subtitle;

                                if (selected_word) // If we are storing the word too, we will highlight in the subtitle
                                {
                                    // Make selected word bold in the subtitles, might not work for all languages :(
                                    card_data[ankiSubtitleSelected] = subtitle.replace(new RegExp(`(?<![\u0400-\u04ff])${selected_word}(?![\u0400-\u04ff])`, 'gi'), "<b>" + selected_word + "</b>");

                                    // Cloze deletion, replace selected word with underscores matching the word length
                                    // card_data[ankiSubtitleSelected] = subtitle.replace(new RegExp(`(?<![\u0400-\u04ff])${selected_word}(?![\u0400-\u04ff])`, 'gi'), (match) => "_".repeat(match.length));
                                }
                            }
                        }

                        // Get the translation text (will fail if its not loaded)
                        if (ankiSubtitleTranslation)
                        {
                            console.log("Fill ankiSubtitleTranslation");

                            const subtitle_translation_element = document.getElementsByClassName('lln-whole-title-translation');
                            if (subtitle_translation_element.length)
                            {
                                card_data[ankiSubtitleTranslation] = subtitle_translation_element[0].innerText;
                            }
                        }

                        // Getting Example sentences 
                        // There are two sets of example sentences, so we can choose between which set we want
                        if (ankiExampleSentencesSelected)
                        {
                            console.log("Fill ankiExampleSentencesSelected, from", ankiExampleSentenceSource);

                            const example_sentences_element = document.getElementsByClassName('lln-word-examples');
                            if (example_sentences_element.length)
                            {
                                let example_sentences_list = [];
                                switch (ankiExampleSentenceSource)
                                {
                                    case "Both":
                                        if (example_sentences_element[0]) 
                                        {
                                            example_sentences_list = Array.from(example_sentences_element[0].children).slice(1);
                                        }
                                        if (example_sentences_element[1]) 
                                        {
                                            const tmp = Array.from(example_sentences_element[1].children).slice(1);
                                            example_sentences_list = example_sentences_list.concat(tmp);
                                        }

                                        break;
                                    case "Current":
                                        if (example_sentences_element[0])
                                            example_sentences_list = Array.from(example_sentences_element[0].children).slice(1);
                                        break;
                                    case "Tatoeba":
                                        if (example_sentences_element[1])
                                            example_sentences_list = Array.from(example_sentences_element[1].children).slice(1);
                                        break;
                                    case "None": // fallthrough
                                    default:
                                        example_sentences_list = [];
                                        break;
                                }

                                console.log("Example sentences :", example_sentences_list);

                                card_data[ankiExampleSentencesSelected] = ''; // initialize or we get a 'undefined' as first value

                                example_sentences_list.forEach(element =>
                                {
                                    card_data[ankiExampleSentencesSelected] += element.innerText + "<br>";
                                });
                            }
                        }

                        // Get audio for subtitle we are on, do it last, as sometimes we can run past the end of the
                        // subtitle we want, then we end up saving the next subtitle instead.
                        if (ankiAudioSelected)
                        {
                            console.log("Fill ankiAudioSelected");

                            let sub_index = 0;
                            const element = document.querySelector('#lln-subs');
                            if (element)
                            {
                                sub_index = element.dataset.index;
                            }
                            const audio_filename = `LLW_to_Anki_${video_id}_${sub_index}.webm`;

                            if (!llw_audio_filenames.includes(audio_filename))
                            {
                                const audio_raw_data = await Video_Get_Audio();
                                if (audio_raw_data)
                                {
                                    llw_audio_filenames.push(audio_filename);
                                    console.log(`${audio_filename} added to audio list`);

                                    audio_data['data'] = audio_raw_data;
                                    audio_data['filename'] = audio_filename;

                                    card_data[ankiAudioSelected] = '[sound:' + audio_filename + ']';
                                }
                                else
                                {
                                    console.log("We did not get anything back for the Audio data")
                                }
                            }
                            else
                            {
                                console.log(`${audio_filename} already exists.`);
                                card_data[ankiAudioSelected] = '[sound:' + audio_filename + ']';
                            }
                        }

                        if (ankiAiAssistantSelected)
                        {
                            console.log("Fill ankiAiAssistantSelected");

                            const ai_element = document.getElementsByClassName('lexa-html')[0];
                            if (ai_element)
                            {
                                const ai_text = ai_element.textContent;
                                card_data[ankiAiAssistantSelected] = ai_text;
                            }
                        }

                        console.log("Card data to send to Anki :", card_data);

                        console.log("Audio Data :", audio_data);
                        console.log("Image Data :", image_data);

                        const anki_settings = {
                            "deck": ankiDeckNameSelected,
                            "note": ankiNoteNameSelected,
                            "url": ankiConnectUrl || 'http://localhost:8765',
                        }

                        // if (word_base_form) Highlight_Words_Word_Saved(word_base_form);

                        LLW_Send_Data_To_Anki(anki_settings, card_data, image_data, audio_data);
                    }).catch((error) =>
                    {
                        show_error_message("Permission Error, check Anki is open and extension has permission to connect to Anki (AnkiConnect config 'webCorsOriginList') :" + error);

                        // Since Anki could be closed for this error to happen, it would be possible for the audio or screenshot data not to be sent to Anki,
                        // resulting in the next time a card is made from the same subtitle, an audio or screenshot field is filled with a filename and no data.
                        // We need to remove the filenames from our "cached" list

                        //if (image_data && typeof image_data.filename === "string")
                        //{
                        //    const index = llw_screenshot_filenames.indexOf(image_data.filename);
                        //    if (index !== -1)
                        //    {
                        //        llw_screenshot_filenames.splice(index, 1);
                        //    }
                        //}

                        //if (audio_data && typeof audio_data.filename === "string")
                        //{
                        //    const index = llw_audio_filenames.indexOf(audio_data.filename);
                        //    if (index !== -1)
                        //    {
                        //        llw_audio_filenames.splice(index, 1);
                        //    }
                        //}

                        // NOTE : Should we remove the word from the highlight list?
                        //if (fields && fields.ankiWordSelected)
                        //    Highlight_Words_Remove_Word();
                    });

            });
    }


    //
    // HIGHLIGHT WORDS
    //

    // Here we are checking if the user toggles the highlighting words setting, this will save the user
    // having to refresh the page to get or remove highlighting, same for the colour value
    chrome.storage.onChanged.addListener(function (changes, areaName)
    {
        if (areaName === 'local') // or 'sync' if using sync storage
        {
            let stylesheet_needs_update = false;

            // oldValue, newValue are special names from the chrome API, don't rename them
            for (const [key, { oldValue, newValue }] of Object.entries(changes))
            {
                console.log(`${key} has changed from '${oldValue}' to '${newValue}'`);

                if (key === 'ankiHighLightSavedWords')
                {
                    llw_highlight_words = newValue ?? true;
                    stylesheet_needs_update = true;
                }
                else if (key === 'ankiHighLightColour')
                {
                    llw_highlight_colour = newValue || 'LightCoral';
                    stylesheet_needs_update = true;
                }
                else if (key === 'ankiPuaseOnSavedWord')
                {
                    llw_pause_on_saved_word = newValue ?? false;
                }
                else if (key === 'ankiHighlightWordList')
                {
                    // TODO : stop this call when we call our own save function,
                    //          Highlight_Words_Store() triggers this

                    // lowercase to match how words are compared everywhere else
                    const words = Array.isArray(newValue) ? newValue : [];
                    llw_saved_words = [...new Set(words.map(word => word.toLowerCase()))];
                    stylesheet_needs_update = true;
                }
            }

            if (stylesheet_needs_update)
            {
                Highlight_Words_Update_Stylesheet();
            }
        }
    });

    function Highlight_Words_Setup()
    {
        chrome.storage.local.get(['ankiHighlightWordList', 'ankiHighLightColour', 'ankiHighLightSavedWords', 'ankiPuaseOnSavedWord'],
            ({ ankiHighlightWordList, ankiHighLightColour, ankiHighLightSavedWords, ankiPuaseOnSavedWord }) =>
            {
                const stored_words = Array.isArray(ankiHighlightWordList) ? ankiHighlightWordList : [];

                // lowercase and dedupe once on load, the Set keeps first-seen order
                llw_saved_words = [...new Set(stored_words.map(word => word.toLowerCase()))];
                if (llw_saved_words.length !== stored_words.length)
                {
                    Highlight_Words_Store();
                }

                llw_highlight_colour = ankiHighLightColour || 'LightCoral';
                llw_highlight_words = ankiHighLightSavedWords ?? true;
                llw_pause_on_saved_word = ankiPuaseOnSavedWord ?? false;

                Highlight_Words_Update_Stylesheet();

                console.log("Highlight word settings:", { llw_saved_words, llw_highlight_colour, llw_highlight_words, llw_pause_on_saved_word });

                let observed_element = null;
                let highlight_queued = false;

                const observer = new MutationObserver((mutation_list) =>
                {
                    // only react to nodes being added or removed, not style or class changes
                    if (!mutation_list.some(mutation => mutation.type === 'childList') || highlight_queued)
                    {
                        return;
                    }

                    // batch a burst of mutations into one highlight pass per frame
                    highlight_queued = true;
                    requestAnimationFrame(() =>
                    {
                        highlight_queued = false;
                        Auto_Pause_On_Saved_Word();
                    });
                });

                // keep checking in case the content element is replaced
                setInterval(() =>
                {
                    const sub_content_element = document.getElementById('lln-subs-content');
                    if (sub_content_element && sub_content_element !== observed_element)
                    {
                        console.log("Subtitle content element found!");
                        observer.disconnect();
                        observer.observe(sub_content_element, { childList: true, subtree: true });
                        observed_element = sub_content_element;

                        Auto_Pause_On_Saved_Word();
                    }
                }, 500);
            }
        );
    }

    function Highlight_Words_Update_Stylesheet()
    {
        console.log("[Highlight_Words_Update_Stylesheet]");

        if (!llw_highlight_style_element)
        {
            llw_highlight_style_element = document.createElement('style');
            llw_highlight_style_element.id = 'llw-highlight-style';
            document.head.appendChild(llw_highlight_style_element);
        }

        if (!llw_highlight_words || llw_saved_words.length === 0)
        {
            llw_highlight_style_element.textContent = "";
            return;
        }

        const escape_css_string = (text) => text.replace(/["\\]/g, '\\$&');

        // the "i" flag makes the match case-insensitive, key looks like WORD|писать|ru
        const selectors = llw_saved_words.map(word =>
            `#lln-subs [data-word-key^="WORD|${escape_css_string(word)}|" i]`);

        llw_highlight_style_element.textContent =
            `${selectors.join(',\n')} { color: ${llw_highlight_colour} !important; }`;
    }

    function Highlight_Words_Word_Saved(base_form_word)
    {
        const word = base_form_word.toLowerCase();

        // NOTE : always store the saved word, regardless of highlighting
        if (!llw_saved_words.includes(word))
        {
            console.log(`Adding base form to word list : ${word}`);
            llw_saved_words.push(word);
            Highlight_Words_Store();
            Highlight_Words_Update_Stylesheet();  // the new word lights up straight away
        }

        Auto_Pause_On_Saved_Word();
    }


    function Highlight_Words_Store()
    {
        chrome.storage.local.set({ ankiHighlightWordList: llw_saved_words });
    }

    function Highlight_Words_Remove_Word()
    {
        const selected_element = document.getElementsByClassName('lln-is-open-in-full-dict')[0];
        if (!selected_element)
        {
            console.log("Unable to find element 'lln-is-open-in-full-dict'");
            return;
        }

        const base_word_form = selected_element.dataset.wordKey?.split('|')[1]?.toLowerCase();
        if (!base_word_form)
        {
            console.log("Selected element has no usable 'data-word-key'");
            return;
        }

        const index = llw_saved_words.indexOf(base_word_form);
        if (index === -1)
        {
            console.log(`Cannot remove '${base_word_form}', it is not in the highlight list`);
            return;
        }

        llw_saved_words.splice(index, 1);
        console.log(`Removed '${base_word_form}' from highlight list`);

        Highlight_Words_Store();
        Highlight_Words_Update_Stylesheet();
    }

    function Auto_Pause_On_Saved_Word()
    {
        if (!llw_pause_on_saved_word) return;

        const subtitle_element = document.getElementById('lln-subs');
        if (!subtitle_element) return;

        const a_saved_word_was_found_in_subtitle = [...subtitle_element.querySelectorAll('[data-word-key^="WORD|"]')]
            .some((element) =>
            {
                const inner_word = element.innerText.toLowerCase();
                const base_form_word = element.dataset.wordKey.split('|')[1]?.toLowerCase();

                return llw_saved_words.includes(inner_word) ||
                    (base_form_word && llw_saved_words.includes(base_form_word));
            });

        if (a_saved_word_was_found_in_subtitle)
        {
            const auto_pause_element = document.getElementsByClassName('lln-toggle')[0];
            if (auto_pause_element && !auto_pause_element.checked)
            {
                auto_pause_element.click();
                console.log(`Autopause should be 'ON'`);

                // TODO : wait for video to pause then toggle it back to initial state?
            }
        }
    }

    //
    // SEND TO ANKI
    //

    function LLW_Send_Data_To_Anki(anki_settings, fields, image_data, audio_data)
    {
        console.log("Destination : ", anki_settings);

        // TODO : move this check before we collect the data
        if (Object.keys(fields).length === 0)
        {
            show_error_message("No fields were set, please set a field in the settings");
            return;
        }

        console.log("fields : ", fields);

        let actions = [];

        if (image_data.data)
        {
            console.log("Adding image to note :", image_data);
            actions.push({
                "action": "storeMediaFile",
                "params": {
                    "filename": image_data.filename,
                    "data": image_data.data
                }
            });
        }

        if (audio_data.data)
        {
            console.log("Adding audio to note :", audio_data);
            actions.push({
                "action": "storeMediaFile",
                "params": {
                    "filename": audio_data.filename,
                    "data": audio_data.data
                }
            });
        }

        actions.push({
            "action": "addNote",
            "params": {
                "note": {
                    "modelName": anki_settings.note,
                    "deckName": anki_settings.deck,
                    "fields": fields,
                    "tags": ["LLW_to_Anki"],
                    "options": {
                        "allowDuplicate": true,
                    }
                }
            }
        });

        console.log("actions : ", actions);

        const body = {
            "action": "multi",
            "params": {
                "actions": actions
            }
        };

        console.log("body : ", body);


        fetch(anki_settings.url, {
            method: "POST",
            body: JSON.stringify(body),
        })
            .then((res) =>
            {
                if (!res.ok)
                {
                    throw new Error(`AnkiConnect returned HTTP ${res.status}`);
                }
                return res.json();
            })
            .then((data) =>
            {
                console.log("Fetch Return : ", data);

                // AnkiConnect version 4 style replies are the array itself, 
                // version 6 wraps it in { result, error }
                if (!Array.isArray(data) && data.error)
                {
                    show_error_message(`AnkiConnect error: ${data.error}`);
                    return false;
                }
                const responses = Array.isArray(data) ? data : data.result;

                let has_error = false;
                responses.forEach((response, index) =>
                {
                    if (response.error)
                    {
                        show_error_message(`Error in response ${index + 1}: ${response.error}`);
                        has_error = true;
                    }
                });

                if (has_error) return false;

                show_success_message("Successfully added to ANKI");
            })
            .catch((error) =>
            {
                show_error_message(`Could not reach Anki, is it running with AnkiConnect enabled? (${error})`);
            })
    }

    //
    // DELICIOUS TOAST
    //

    function show_success_message(message)
    {
        Toastify({
            text: message,
            duration: 3000,
            style: {
                background: "light blue",
            }
        }).showToast();
        console.log(message);
    }

    function show_error_message(message)
    {
        Toastify({
            text: message,
            duration: 3000,
            style: {
                background: "red",
            }
        }).showToast();
        console.log(message);
    }

})();

